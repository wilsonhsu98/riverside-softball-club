import i18n from '../../i18n';
import {
  types as rootTypes,
  actions as rootActions,
  // getters as rootGetters,
  // state as rootState,
  promiseImage,
  snapShot,
  snapShotReconnect,
} from '../root';
import { types as userTypes } from './user';
import { actions as recordActions, types as recordTypes } from './record';
import { db, auth, fieldValue, timestamp, f_timestamp } from '../../firebase';
import router from '../../router';
import { evaluateTeamScore, formatDate } from '../../libs/utils';
import { openDB } from 'idb';

const dbInit = teamCode => {
  const tableName = `${teamCode}_games`;

  // 每支球隊各自的 object store 是第一次被用到時才用「升版」的方式加進同一個共用的
  // IndexedDB 資料庫，而每次升版都會讓所有其他球隊已經開著的連線收到 `blocking`、被迫
  // `close()`——如果那個連線當下正好有 get/set 之類的 transaction 在跑，就會丟出
  // InvalidStateError: The database connection is closing。這裡讓連線被擠掉時自動用同一個
  // version 重新打開一個新連線頂替（這次不會再觸發升版，因為 store 早就建立好了），後面呼叫
  // get/set 等方法時就不會繼續對著一個已關閉的連線送 transaction。
  let dbPromise;
  const openAtVersion = v =>
    openDB(process.env.VUE_APP_PROJECTNAME, v, {
      upgrade(db, undefined, newVersion) {
        if (!db.objectStoreNames.contains(tableName)) {
          window.localStorage.setItem('idb', newVersion);
          db.createObjectStore(tableName);
        }
      },
      blocking(e) {
        // https://stackoverflow.com/questions/43215199/indexeddb-onupgradeneeded-event-never-finishes
        e.target.close();
        dbPromise = openAtVersion(v);
      },
    });

  dbPromise = new Promise(resolve => {
    const version = window.localStorage.getItem('idb') || 1;
    openDB(process.env.VUE_APP_PROJECTNAME, parseInt(version, 10), {
      blocking(e) {
        // https://stackoverflow.com/questions/43215199/indexeddb-onupgradeneeded-event-never-finishes
        e.target.close();
      },
    })
      .then(db => {
        db.close();
        if (db.objectStoreNames.contains(tableName)) {
          return db.version;
        } else {
          return db.version + 1;
        }
      })
      .then(v => {
        resolve(openAtVersion(v));
      });
  });

  // 就算連線被擠掉的當下重連還沒完成，這個呼叫也不用整個丟出 InvalidStateError 讓外面的
  // promise chain 中斷——反正 idb 只是本地快取，這次讀寫失敗、下次連線好了再重試就好，不影響
  // Firestore 那邊的正確性。getAll/keys 的呼叫端會直接對結果做 .map()，所以失敗時要回傳空
  // 陣列而不是 undefined，不然只是把同一個 crash 換個地方發生。
  const withConnection = (fn, fallback) =>
    dbPromise.then(fn).catch(error => {
      if (error && error.name === 'InvalidStateError') return fallback;
      throw error;
    });

  return {
    get(key) {
      return withConnection(db => db.get(tableName, key));
    },
    getAll() {
      return withConnection(db => db.getAll(tableName), []);
    },
    set(key, val) {
      return withConnection(db => db.put(tableName, val, key));
    },
    delete(key) {
      return withConnection(db => db.delete(tableName, key));
    },
    clear() {
      return withConnection(db => db.clear(tableName));
    },
    keys() {
      return withConnection(db => db.getAllKeys(tableName), []);
    },
    close() {
      return withConnection(db => db.close()).catch(() => {});
    },
  };
};

// dbInit() opens a live IndexedDB connection that's only ever closed if a
// *different* teamCode's version upgrade forces it out — reusing it for
// repeat calls on the same team, and explicitly closing it before switching
// teams, keeps listenTeamChange() from leaking one connection per switch.
let cachedIdbTeamCode = null;
let cachedIdbKeyval = null;
const getTeamIdbKeyval = teamCode => {
  if (cachedIdbTeamCode === teamCode && cachedIdbKeyval) {
    return cachedIdbKeyval;
  }
  if (cachedIdbKeyval) cachedIdbKeyval.close();
  cachedIdbTeamCode = teamCode;
  cachedIdbKeyval = dbInit(teamCode);
  return cachedIdbKeyval;
};

const types = {
  FETCH_TEAM: 'TEAM/FETCH_TEAM',
  FETCH_DEMO_TEAM: 'TEAM/FETCH_DEMO_TEAM',
  CLEAR_TEAM: 'TEAM/CLEAR_TEAM',
  SET_KEYWORD: 'TEAM/SET_KEYWORD',
  SEARCH_TEAM: 'TEAM/SEARCH_TEAM',
  SEARCH_RECENT_GAMES: 'TEAM/SEARCH_RECENT_GAMES',
  SEARCH_ALL_TEAM: 'TEAM/SEARCH_ALL_TEAM',
  FETCH_REQUESTS: 'TEAM/FETCH_REQUESTS',
  CACHE_TEAMS: 'TEAM/CACHE_TEAMS',
  SET_CLOCK: 'TEAM/SET_CLOCK',
  ENABLE_CLOCK: 'TEAM/ENABLE_CLOCK',
};

const state = {
  teamInfo: {
    teamCode: '',
    teamName: '',
    teamIntro: '',
    otherNames: '',
    score: undefined,
    scoreKVP: {},
    players: [{}],
    benches: [{}],
    icon: '',
    unlockGames: [],
    teamType: 'softball', // ['softball', 'baseball']
    pitcherInn: 7, // [7, 9]
  },
  demoTeam: undefined,
  keyword: '',
  teamList: [],
  recentGames: [],
  allTeams: [],
  requests: [],
  cacheTeamsResponse: undefined,
  clock: undefined,
  isClockRunning: false,
};

const getters = {
  teamInfo: state => state.teamInfo,
  teamNames: state => [
    state.teamInfo.teamName,
    ...state.teamInfo.otherNames
      .split(/[，、,]+/)
      .filter(team => team)
      .sort((a, b) => a.localeCompare(b)),
  ],
  keyword: state => state.keyword,
  teamList: state => state.teamList,
  recentGames: state => state.recentGames,
  allTeams: state => state.allTeams,
  requests: state => state.requests,
  clock: state => state.clock,
};

// The team-doc listener below re-enters its `if (clock)` branch on every
// unrelated write to the team doc (roster edits, new games, etc.) for as
// long as a clock is active, which would otherwise spawn another
// concurrent requestAnimationFrame loop each time. This guard makes sure
// only one tick loop is ever scheduled at a time.
let clockLoopActive = false;

const actions = {
  editTeam({ commit }, data) {
    const { code: teamCode, nextAction } = data;
    commit(rootTypes.LOADING, true);
    const refTeamDoc = db.collection('teams').doc(teamCode);
    const refPlayerDoc = db.collection('accounts').doc(auth.currentUser.uid);
    Promise.all([
      promiseImage(data.icon, 'icon'),
      refTeamDoc.get(),
      refPlayerDoc.get(),
    ])
      .then(res => {
        const [url, teamDoc, playerDoc] = res;
        window.trackRead('editTeam: team doc', 1);
        window.trackRead('editTeam: current player doc', 1);
        if (teamDoc.exists && data.isNew) {
          rootActions.alert({ commit }, i18n.t('msg_duplicate_team'));
          return false;
        } else {
          const batch = db.batch();
          data.players.forEach(player => {
            if (player.uid) {
              // set player role
              batch.set(
                db.collection('accounts').doc(player.uid),
                {
                  teamRoles: {
                    [teamCode]: player.manager ? 'manager' : 'player',
                  },
                  teams: fieldValue.arrayUnion(teamCode),
                },
                { merge: true },
              );
            } else if (player.self) {
              // forced set self role to manager
              batch.set(
                refPlayerDoc,
                {
                  teamRoles: { [teamCode]: 'manager' },
                  teams: fieldValue.arrayUnion(teamCode),
                },
                { merge: true },
              );
            }
          });
          const players2benches = data.prePlayers
            .filter(prePlayer => {
              if (
                !data.players
                  .map(player => player.name)
                  .includes(prePlayer.name)
              ) {
                // remove from player
                batch.set(
                  refTeamDoc,
                  {
                    players: {
                      [prePlayer.name]: fieldValue.delete(),
                    },
                  },
                  { merge: true },
                );
                if (
                  prePlayer.uid &&
                  !data.players
                    .map(player => player.uid)
                    .includes(prePlayer.uid)
                ) {
                  // change player role to bench
                  batch.set(
                    db.collection('accounts').doc(prePlayer.uid),
                    {
                      teamRoles: {
                        [teamCode]: 'bench',
                      },
                      teams: fieldValue.arrayUnion(teamCode),
                    },
                    { merge: true },
                  );
                  return true;
                }
              }
            })
            .map(prePlayer => {
              return {
                uid: prePlayer.uid,
                msg: prePlayer.name,
                photo: prePlayer.photo,
              };
            });
          const benches2players = data.preBenches
            .filter(prePlayer => {
              if (
                !data.benches.map(player => player.uid).includes(prePlayer.uid)
              ) {
                // change player role to bench
                batch.set(
                  db.collection('accounts').doc(prePlayer.uid),
                  {
                    teamRoles: {
                      [teamCode]: fieldValue.delete(),
                    },
                    teams: fieldValue.arrayRemove(teamCode),
                  },
                  { merge: true },
                );
              } else {
                // change player role to player
                batch.set(
                  db.collection('accounts').doc(prePlayer.uid),
                  {
                    teamRoles: {
                      [teamCode]: 'player',
                    },
                    teams: fieldValue.arrayUnion(teamCode),
                  },
                  { merge: true },
                );
                // remove from bench
                batch.set(
                  refTeamDoc,
                  {
                    benches: {
                      [prePlayer.uid]: fieldValue.delete(),
                    },
                  },
                  { merge: true },
                );
                return data.benches.find(
                  player => player.name && player.uid === prePlayer.uid,
                );
              }
            })
            .map(prePlayer => {
              const find = data.benches.find(
                player => player.uid === prePlayer.uid,
              );
              return {
                manager: false,
                number: find.number,
                uid: find.uid,
                name: find.name,
                photo: find.photo,
              };
            });
          const players = [...data.players, ...benches2players].reduce(
            (acc, player) => {
              const { name, number = '', manager, photo, uid } = player;
              acc[name] = {
                number,
                manager,
                ...((uid || player.self) && {
                  uid: player.self ? playerDoc.id : uid,
                  photo: player.self ? playerDoc.data().photo : photo,
                }),
              };
              return acc;
            },
            {},
          );
          const preBenches = data.preBenches.reduce((acc, player) => {
            const { uid } = player;
            acc[uid] = fieldValue.delete();
            return acc;
          }, {});
          const benches = [
            ...data.benches.filter(player => !player.name),
            ...players2benches,
          ].reduce((acc, player) => {
            const { msg, uid, photo } = player;
            acc[uid] = { msg, uid, photo };
            return acc;
          }, preBenches);
          batch.set(
            refTeamDoc,
            {
              name: data.name,
              subNames: data.subNames,
              teamType: data.teamType,
              pitcherInn: data.pitcherInn,
              intro: data.intro,
              icon: url,
              players,
              benches,
              timestamp,
              ...(data.isNew ? { createTime: timestamp } : undefined),
            },
            { merge: true },
          );
          return batch.commit();
        }
      })
      .then(res => {
        commit(rootTypes.LOADING, false);
        if (typeof nextAction === 'function') {
          nextAction();
        }
        if (res !== false && data.isNew) {
          router.push('/main/user');
        }
      })
      .catch(error => {
        commit(rootTypes.LOADING, false);
        console.log('Error getting document:', error);
      });
  },
  editTeamScore({ commit }, data) {
    const { teamCode, score, scoreKVP, nextAction } = data;
    commit(rootTypes.LOADING, true);
    new Promise(resolve => {
      if (score && scoreKVP) {
        resolve({ score, scoreKVP });
      } else {
        Promise.all([
          db
            .collection('teams')
            .doc(teamCode)
            .get(),
          db.collection(`teams/${teamCode}/games`).get(),
        ]).then(res => {
          const [teamDoc, gameCollection] = res;
          window.trackRead('editTeamScore: team doc', 1);
          window.trackRead(
            'editTeamScore: games in the team',
            gameCollection.docs.length || 1,
          );
          const data = teamDoc.data();
          const {
            benches: benches_ = {},
            players: players_ = {},
          } = teamDoc.data();
          const players = Object.keys(players_).map(name => ({
            name,
            manager: players_[name].manager,
            number: players_[name].number,
            uid: players_[name].uid,
            photo: players_[name].photo,
          }));
          const benches = Object.keys(benches_).map(uid => ({
            uid,
            msg: benches_[uid].msg,
            photo: benches_[uid].photo,
          }));

          const teamInfo = {
            teamCode: teamDoc.id,
            teamName: data.name,
            teamIntro: data.intro,
            otherNames: data.subNames,
            players: players.sort((a, b) => a.number - b.number),
            benches: benches.sort((a, b) => a.number - b.number),
            icon: data.icon,
            unlockGames: [...(data.unlockGames || [])],
          };
          const games = gameCollection.docs.map(doc => doc.data());
          const records = [].concat(
            ...gameCollection.docs.map(doc => doc.data().orders).filter(r => r),
          );
          resolve(
            evaluateTeamScore({
              teamInfo,
              games,
              records,
            }),
          );
        });
      }
    })
      .then(({ score, scoreKVP }) => {
        console.log(teamCode, score);
        return db
          .collection('teams')
          .doc(teamCode)
          .set({ score, scoreKVP }, { merge: true });
      })
      .then(() => {
        commit(rootTypes.LOADING, false);
        if (typeof nextAction === 'function') {
          nextAction();
        }
      })
      .catch(error => {
        console.log('Error getting document:', error);
      });
  },
  deleteTeam({ commit }, data) {
    const { teamCode, nextAction } = data;
    // remove role & team (player bench manager), remove team, deny team request
    commit(rootTypes.LOADING, true);
    Promise.all([
      db
        .collection('accounts')
        .where('teams', 'array-contains', teamCode)
        .get(),
      db
        .collection('requests')
        .where('teamCode', '==', teamCode)
        .get(),
      db.collection(`teams/${teamCode}/players`).get(),
      db.collection(`teams/${teamCode}/benches`).get(),
      db.collection(`teams/${teamCode}/games`).get(),
    ])
      .then(res => {
        const [
          accountCollection,
          requestCollection,
          playerCollection,
          benchCollection,
          gameCollection,
        ] = res;
        window.trackRead(
          'deleteTeam: accounts in the team',
          accountCollection.docs.length || 1,
        );
        window.trackRead(
          'deleteTeam: request join the team',
          requestCollection.docs.length || 1,
        );
        window.trackRead(
          'deleteTeam: players in the team',
          playerCollection.docs.length || 1,
        );
        window.trackRead(
          'deleteTeam: benches in the team',
          benchCollection.docs.length || 1,
        );
        window.trackRead(
          'deleteTeam: games in the team',
          gameCollection.docs.length || 1,
        );
        const batch = db.batch();
        accountCollection.docs.forEach(doc => {
          batch.set(
            doc.ref,
            {
              teamRoles: {
                [teamCode]: fieldValue.delete(),
              },
              teams: fieldValue.arrayRemove(teamCode),
            },
            { merge: true },
          );
        });
        requestCollection.docs.forEach(doc => {
          batch.set(
            doc.ref,
            {
              status: 'deleted',
              timestamp,
            },
            { merge: true },
          );
        });
        playerCollection.docs.forEach(doc => {
          batch.delete(doc.ref);
        });
        benchCollection.docs.forEach(doc => {
          batch.delete(doc.ref);
        });
        gameCollection.docs.forEach(doc => {
          batch.delete(doc.ref);
        });
        batch.delete(db.collection('teams').doc(teamCode));
        return batch.commit();
      })
      .then(() => {
        commit(rootTypes.LOADING, false);
        if (typeof nextAction === 'function') {
          nextAction();
        } else {
          router.push('/main/user');
        }
      })
      .catch(error => {
        console.log('Error getting document:', error);
      });
  },
  fetchTeamInfo({ commit }, teamCode) {
    commit(types.CLEAR_TEAM);
    commit(rootTypes.LOADING, true);
    db.collection('teams')
      .doc(teamCode)
      .get()
      .then(teamDoc => {
        window.trackRead('fetchTeamInfo: team', 1);
        if (teamDoc.exists) {
          const {
            benches: benches_ = {},
            players: players_ = {},
            ...others
          } = teamDoc.data();
          const players = Object.keys(players_).map(name => ({
            name,
            manager: players_[name].manager,
            number: players_[name].number,
            uid: players_[name].uid,
            photo: players_[name].photo,
          }));
          const benches = Object.keys(benches_).map(uid => ({
            uid,
            msg: benches_[uid].msg,
            photo: benches_[uid].photo,
          }));
          commit(types.FETCH_TEAM, {
            id: teamDoc.id,
            players,
            benches,
            ...others,
          });
        }
        commit(rootTypes.LOADING, false);
      });
  },
  listenTeamChange({ commit, state }, teamCode) {
    if (teamCode) {
      const idbKeyval = getTeamIdbKeyval(teamCode);
      if (typeof snapShot.team === 'function') snapShot.team();
      snapShotReconnect.team = () =>
        db
          .collection('teams')
          .doc(teamCode)
          .onSnapshot({ includeMetadataChanges: true }, async teamDoc => {
            if (teamDoc.metadata.hasPendingWrites) {
              return;
            }
            if (teamDoc.exists) {
              window.trackRead('listenTeamChange: team', 1);
              const {
                icon,
                games = {},
                benches: benches_ = {},
                players: players_ = {},
                unlockGames = [],
                clock,
                ...others
              } = teamDoc.data();
              commit(rootTypes.SET_TEAMICON, icon);
              commit(
                recordTypes.GET_PLAYERS,
                Object.keys(players_).map(name => ({
                  id: name,
                  data: players_[name],
                })),
              );

              const localGames = await idbKeyval.getAll();
              const localIds = localGames.map(g => g.id);
              const serverIds = Object.keys(games);
              const gameShouldDeletes = localGames
                .filter(g => !serverIds.includes(g.id))
                .map(g => g.id);
              const gameShouldUpdates = localGames
                .filter(
                  game =>
                    !game.timestamp ||
                    (games[game.id] &&
                      game.timestamp &&
                      !games[game.id].isEqual(game.timestamp)),
                )
                .map(game => game.id)
                .concat(serverIds.filter(game => !localIds.includes(game)));
              const deleteTasks = gameShouldDeletes.map(id =>
                idbKeyval.delete(id),
              );
              const updateTasks = gameShouldUpdates.map(id =>
                db
                  .doc(`teams/${teamCode}/games/${id}`)
                  .get()
                  .then(doc =>
                    idbKeyval.set(doc.id, { id: doc.id, ...doc.data() }),
                  ),
              );
              window.trackRead(
                'listenTeamChange: games need to update',
                updateTasks.length || 1,
              );
              await Promise.all([...deleteTasks, ...updateTasks]);
              const records = await idbKeyval.getAll();
              recordActions.operateGames(
                { commit },
                records.map(({ id, ...data }) => ({
                  id,
                  data: { ...data },
                })),
                teamCode,
              );

              const players = Object.keys(players_).map(name => ({
                name,
                manager: players_[name].manager,
                number: players_[name].number,
                uid: players_[name].uid,
                photo: players_[name].photo,
              }));
              const benches = Object.keys(benches_).map(uid => ({
                uid,
                msg: benches_[uid].msg,
                photo: benches_[uid].photo,
              }));
              commit(types.FETCH_TEAM, {
                id: teamDoc.id,
                icon,
                players,
                benches,
                games,
                unlockGames,
                ...others,
              });
              if (clock) {
                const clock_ = new f_timestamp(
                  clock.seconds,
                  clock.nanoseconds,
                ).toDate();
                const executeClock = () => {
                  const date = new Date(
                    new Date().getTime() - clock_.getTime(),
                  );
                  const hours = date.getUTCHours();
                  const minutes = `0${date.getUTCMinutes()}`;
                  const seconds = `0${date.getUTCSeconds()}`;
                  const formattedTime = `${hours}:${minutes.substr(
                    -2,
                  )}:${seconds.substr(-2)}`;
                  if (state.isClockRunning) {
                    if (state.clock !== formattedTime) {
                      commit(types.SET_CLOCK, formattedTime);
                    }
                    window.requestAnimationFrame(executeClock);
                  } else {
                    clockLoopActive = false;
                  }
                };
                commit(types.ENABLE_CLOCK, true);
                if (!clockLoopActive) {
                  clockLoopActive = true;
                  window.requestAnimationFrame(executeClock);
                }
              } else {
                commit(types.SET_CLOCK, undefined);
                commit(types.ENABLE_CLOCK, false);
              }
            }
          });
      snapShot.team = snapShotReconnect.team();
    } else {
      commit(rootTypes.SET_TEAMICON, '');
    }
  },
  searchDemo({ commit, state }) {
    if (!state.demoTeam) {
      db.collection('teams')
        .doc('DEMO')
        .get()
        .then(doc => {
          window.trackRead('searchDemoTeam', 1);
          const data = doc.data();
          const demoTeam = {
            teamCode: doc.id,
            icon: data.icon,
            name: data.name,
            subNames: data.subNames,
            keyword: `${data.name}${
              data.subNames ? `${data.subNames.replace(/,/g, '')}` : ''
            }`,
          };
          commit(types.FETCH_DEMO_TEAM, demoTeam);
          commit(userTypes.FETCH_TEAMS, [demoTeam]);
        });
    }
  },
  searchTeams({ commit, state }, { keyword = '', type }) {
    commit(types.SET_KEYWORD, keyword);
    if (!keyword) {
      switch (type) {
        case 'join':
          commit(types.SEARCH_TEAM, []);
          break;
        case 'anonymous':
          commit(userTypes.FETCH_TEAMS, state.demoTeam ? [state.demoTeam] : []);
          break;
      }
      return;
    }
    commit(rootTypes.LOADING, true);
    new Promise(resolve => {
      if (state.cacheTeamsResponse) {
        resolve(state.cacheTeamsResponse);
      } else {
        db.collection('teams')
          .get()
          .then(teamCollection => {
            window.trackRead('searchTeams', teamCollection.docs.length || 1);
            const filterTeams = teamCollection.docs.map(doc => {
              const data = doc.data();
              return {
                teamCode: doc.id,
                icon: data.icon,
                name: data.name,
                subNames: data.subNames,
                keyword: `${data.name}${
                  data.subNames ? `${data.subNames.replace(/,/g, '')}` : ''
                }`,
                score: data.score,
              };
            });
            commit(types.CACHE_TEAMS, filterTeams);
            resolve(filterTeams);
          });
      }
    }).then(teams => {
      const filterTeams = teams
        .filter(team => {
          if (['***', '＊＊＊'].includes(keyword)) return true;
          return keyword
            ? team.keyword.match(
                new RegExp(
                  keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
                  'ig',
                ),
              )
            : false;
        })
        .map(team => {
          return {
            ...team,
            score: team.teamCode === 'DEMO' ? 101 : team.score,
          };
        })
        .sort((a, b) => {
          if (typeof a.score < typeof b.score) {
            return -1;
          }
          if (a.score > b.score) {
            return -1;
          } else if (a.score === b.score) {
            return b.name.localeCompare(a.name);
          } else {
            return 1;
          }
        });

      switch (type) {
        case 'join':
          commit(
            types.SEARCH_TEAM,
            filterTeams.filter(team => team.teamCode !== 'DEMO'),
          );
          break;
        case 'anonymous':
          commit(userTypes.FETCH_TEAMS, filterTeams);
          break;
      }
      commit(rootTypes.LOADING, false);
    });
  },
  requestJoin({ commit }, data) {
    commit(rootTypes.LOADING, true);
    const batch = db.batch();
    batch.set(
      db.collection('requests').doc(`${data.teamCode}-${data.uid}`),
      { ...data, status: '', timestamp },
      { merge: true },
    );
    batch
      .commit()
      .then(() => {
        window.scrollTo(0, 0);
        commit(rootTypes.LOADING, false);
        // dispatch("fetchRequests", data.uid);
      })
      .catch(error => {
        console.log('Error getting document:', error);
      });
  },
  fetchPersonalRequests({ commit }, uid) {
    commit(rootTypes.LOADING, true);
    if (typeof snapShot.request === 'function') snapShot.request();
    snapShotReconnect.request = () =>
      db
        .collection('requests')
        .where('uid', '==', uid)
        .onSnapshot({ includeMetadataChanges: true }, requestCollection => {
          if (requestCollection.metadata.hasPendingWrites) {
            return;
          }
          window.trackRead(
            'fetchPersonalRequests',
            requestCollection.docs.length || 1,
          );
          const requests = requestCollection.docs
            .map(doc => {
              const { timestamp, ...data } = doc.data();
              return {
                timestamp: timestamp.toDate(),
                ...data,
                id: doc.id,
              };
            })
            .sort((a, b) => b.timestamp - a.timestamp);
          commit(types.FETCH_REQUESTS, requests);
          commit(rootTypes.LOADING, false);
        });
    snapShot.request = snapShotReconnect.request();
  },
  disconnectPersonalRequests() {
    if (typeof snapShot.request === 'function') snapShot.request();
  },
  handleRequest(undefined, { requestId, action }) {
    const refRequestDoc = db.collection('requests').doc(requestId);
    switch (action) {
      case 'denied':
        refRequestDoc.set({ status: 'denied', timestamp }, { merge: true });
        break;
      case 'delete':
        refRequestDoc.delete();
        break;
      case 'accept':
        refRequestDoc.get().then(request => {
          window.trackRead('handleRequest: accept', 1);
          const data = request.data();
          const batch = db.batch();
          if (data.name) {
            batch.set(
              db.collection('accounts').doc(data.uid),
              {
                teamRoles: {
                  [data.teamCode]: data.teamRole,
                },
                teams: fieldValue.arrayUnion(data.teamCode),
              },
              { merge: true },
            );
            batch.set(
              db.collection('teams').doc(data.teamCode),
              {
                players: {
                  [data.name]: {
                    uid: data.uid,
                    photo: data.photo,
                  },
                },
              },
              { merge: true },
            );
          } else {
            batch.set(
              db.collection('accounts').doc(data.uid),
              {
                teamRoles: {
                  [data.teamCode]: 'bench',
                },
                teams: fieldValue.arrayUnion(data.teamCode),
              },
              { merge: true },
            );
            batch.set(
              db.collection('teams').doc(data.teamCode),
              {
                benches: {
                  [data.uid]: {
                    uid: data.uid,
                    msg: data.msg,
                    photo: data.photo,
                  },
                },
              },
              { merge: true },
            );
          }
          batch.delete(refRequestDoc);
          batch.commit();
        });
        break;
    }
  },
  fetchDummyTeams({ commit }) {
    const currentTime = new Date();
    commit(rootTypes.LOADING, true);
    db.collection('teams')
      .get()
      .then(snapshot => {
        if (snapshot.empty && snapshot.metadata.fromCache) {
          return db.collection('teams').get({ source: 'server' });
        }
        return snapshot;
      })
      .then(teamCollection => {
        if (!teamCollection || teamCollection.empty) return;
        window.trackRead('searchTeams', teamCollection.docs.length || 1);
        const allTeams = teamCollection.docs.map(doc => {
          const data = doc.data();
          return {
            teamCode: doc.id,
            ...data,
            timestamp: data.timestamp.toDate(),
          };
        });

        const today = formatDate(new Date());
        const nextDay = formatDate(
          new Date(new Date().setDate(new Date().getDate() + 1)),
        );
        const next2Days = formatDate(
          new Date(new Date().setDate(new Date().getDate() + 2)),
        );
        const recentGames = allTeams
          .filter(
            t =>
              typeof t.games === 'object' &&
              Object.keys(t.games).some(g =>
                [today, nextDay, next2Days].includes(g.split('-')[0]),
              ),
          )
          .map(t => ({
            name: t.name,
            today: Object.keys(t.games).filter(g =>
              [today].includes(g.split('-')[0]),
            ).length,
            nextDay: Object.keys(t.games).filter(g =>
              [nextDay].includes(g.split('-')[0]),
            ).length,
            next2Days: Object.keys(t.games).filter(g =>
              [next2Days].includes(g.split('-')[0]),
            ).length,
          }));
        const sum = recentGames.reduce(
          (acc, current) => {
            return {
              ...acc,
              today: acc.today + current.today,
              nextDay: acc.nextDay + current.nextDay,
              next2Days: acc.next2Days + current.next2Days,
            };
          },
          {
            name: 'HEADER_SUM_TOTAL',
            today: 0,
            nextDay: 0,
            next2Days: 0,
            col: [today, nextDay, next2Days],
          },
        );

        const filterTeams = allTeams
          .filter(team => {
            const lastTime = new Date(team.timestamp);
            const playerCount = Object.keys(team.players).filter(name => {
              return team.players[name].uid;
            }).length;
            const managerCount = Object.keys(team.players).filter(name => {
              return team.players[name].manager && team.players[name].uid;
            }).length;

            if (
              // !team.icon && // noicon
              currentTime - lastTime > 86400000 * 30 * 1 && // 1個月前
              playerCount === 1 && // only one binding user
              managerCount === 1 && // is manager
              team.teamCode !== 'DEMO' &&
              team.score < 40
            )
              return true;
          })
          .sort((a, b) => a.score - b.score);

        commit(types.SEARCH_TEAM, filterTeams);
        commit(types.SEARCH_RECENT_GAMES, [sum, ...recentGames]);
        commit(types.SEARCH_ALL_TEAM, allTeams);
        commit(rootTypes.LOADING, false);
      });
  },
  leaveFromTeam({ commit }, data) {
    const { teamCode, nextAction } = data;
    const uid = auth.currentUser.uid;
    commit(rootTypes.LOADING, true);
    const refTeamDoc = db.collection('teams').doc(teamCode);
    const refPlayerDoc = db.collection('accounts').doc(uid);

    Promise.all([refTeamDoc.get(), refPlayerDoc.get()])
      .then(res => {
        const [teamDoc, playerDoc] = res;
        const team = teamDoc.data();
        const player = playerDoc.data();
        window.trackRead('leaveFromTeam: team doc', 1);
        window.trackRead('leaveFromTeam: current player doc', 1);

        if (['player', 'bench'].includes(player.teamRoles[teamCode])) {
          const batch = db.batch();

          batch.set(
            refPlayerDoc,
            {
              teamRoles: {
                [teamCode]: fieldValue.delete(),
              },
              teams: fieldValue.arrayRemove(teamCode),
            },
            { merge: true },
          );

          // is player
          const name = Object.keys(team.players).find(
            name => team.players[name].uid === uid,
          );
          if (name) {
            // unbind player
            batch.set(
              refTeamDoc,
              {
                players: {
                  [name]: {
                    photo: fieldValue.delete(),
                    uid: fieldValue.delete(),
                  },
                },
              },
              { merge: true },
            );
          }

          // is bench
          if (team.benches[uid] !== undefined) {
            // remove from bench
            batch.set(
              refTeamDoc,
              {
                benches: {
                  [uid]: fieldValue.delete(),
                },
              },
              { merge: true },
            );
          }
          return batch.commit();
        }
        if (player.teamRoles[teamCode] === 'manager') {
          rootActions.alert({ commit }, i18n.t('msg_disallowed_leave'));
          return false;
        }
      })
      .then(res => {
        commit(rootTypes.LOADING, false);
        if (res !== false) {
          if (typeof nextAction === 'function') {
            nextAction();
          }
          router.push('/main/user');
        }
      })
      .catch(error => {
        console.log('Error getting document:', error);
      });
  },
  migrate({ commit }) {
    commit(rootTypes.LOADING, true);
    db.collection('teams')
      .get()
      .then(teamCollection => {
        window.trackRead('searchTeams', teamCollection.docs.length || 1);
        const allTeams = teamCollection.docs.map(doc => {
          const data = doc.data();
          return {
            teamCode: doc.id,
            ...data,
            timestamp: data.timestamp.toDate(),
          };
        });

        return Promise.all(
          allTeams
            .map(({ teamCode }) =>
              db.collection(`teams/${teamCode}/games`).get(),
            )
            .flat(),
        );
      })
      .then(teams => {
        const games = teams.map(teamCollection =>
          teamCollection.docs.map(doc => ({ ...doc.data(), doc })),
        );
        const filterGames = games.flat().filter(g => g.recorder === '楊智賢');
        const paths = filterGames.reduce((acc, d) => {
          return [...acc, d.doc.ref.path];
        }, []);
        console.log(paths);
        return;

        // const batch = db.batch();
        // paths.slice(0, 100).forEach(path => {
        //   const [, teamCode, , gameId] = path.split('/');
        //   batch.set(
        //     db.doc(`teams/${teamCode}`),
        //     {
        //       games: { [gameId]: timestamp },
        //       timestamp,
        //     },
        //     { merge: true },
        //   );
        //   batch.set(
        //     db.doc(path),
        //     {
        //       // errors: fieldValue.delete(),
        //       timestamp,
        //     },
        //     { merge: true },
        //   );
        // });
        // return batch.commit();
      })
      .then(() => {
        commit(rootTypes.LOADING, false);
      });
  },
  rollback({ commit }, data) {
    commit(rootTypes.LOADING, true);
    Promise.all(
      data.map(t =>
        db
          .collection('teams')
          .doc(t.team.replace('_games', ''))
          .get(),
      ),
    )
      .then(teamDocs => {
        const batch = db.batch();
        teamDocs.forEach(teamDoc => {
          if (teamDoc.exists) {
            const games = data.find(d => d.team === `${teamDoc.id}_games`)
              .games;
            const teamCode = teamDoc.id;
            games.forEach(game => {
              const gameId = game.id;
              const timestamp_ = new f_timestamp(
                game.timestamp.seconds,
                game.timestamp.nanoseconds,
              );
              batch.set(
                db.doc(`teams/${teamCode}/games/${gameId}`),
                {
                  ...game,
                  timestamp: timestamp_,
                },
                { merge: true },
              );
              batch.set(
                db.doc(`teams/${teamCode}`),
                {
                  games: { [gameId]: timestamp_ },
                },
                { merge: true },
              );
            });
          }
        });
        return batch.commit();
      })
      .then(() => {
        rootActions.alert({ commit }, '完成');
        commit(rootTypes.LOADING, false);
      })
      .catch(error => {
        console.log('Error editing document:', error);
        commit(rootTypes.LOADING, false);
      });
  },
  startClock(undefined, teamCode) {
    db.collection('teams')
      .doc(teamCode)
      .set({ clock: timestamp }, { merge: true });
  },
  stopClock(undefined, teamCode) {
    db.collection('teams')
      .doc(teamCode)
      .set({ clock: fieldValue.delete() }, { merge: true });
  },
};

const mutations = {
  [types.CLEAR_TEAM](state) {
    state.teamInfo = {
      teamCode: '',
      teamName: '',
      teamIntro: '',
      otherNames: '',
      score: undefined,
      scoreKVP: {},
      players: [{}],
      benches: [{}],
      icon: '',
      teamType: 'softball',
      pitcherInn: 7,
    };
  },
  [types.FETCH_TEAM](state, data) {
    state.teamInfo = {
      teamCode: data.id,
      teamName: data.name,
      teamIntro: data.intro,
      otherNames: data.subNames,
      score: data.score,
      scoreKVP: data.scoreKVP,
      players: [...data.players].sort((a, b) => a.number - b.number),
      benches: [...data.benches].sort((a, b) => a.number - b.number),
      icon: data.icon,
      unlockGames: [...(data.unlockGames || [])],
      teamType: data.teamType || 'softball', // ['softball', 'baseball']
      pitcherInn: data.pitcherInn || 7, // [7, 9]
    };
  },
  [types.FETCH_DEMO_TEAM](state, data) {
    state.demoTeam = data;
  },
  [types.SET_KEYWORD](state, keyword) {
    state.keyword = keyword;
  },
  [types.SEARCH_TEAM](state, data) {
    state.teamList = data;
  },
  [types.SEARCH_RECENT_GAMES](state, data) {
    state.recentGames = data;
  },
  [types.SEARCH_ALL_TEAM](state, data) {
    state.allTeams = data;
  },
  [types.FETCH_REQUESTS](state, data) {
    state.requests = data;
  },
  [types.CACHE_TEAMS](state, data) {
    state.cacheTeamsResponse = data;
  },
  [types.SET_CLOCK](state, data) {
    state.clock = data;
  },
  [types.ENABLE_CLOCK](state, data) {
    state.isClockRunning = data;
  },
};

export { types, state, getters };
export default {
  state,
  getters,
  actions,
  mutations,
};
