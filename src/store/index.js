import Vue from 'vue';
import Vuex from 'vuex';

// root
import { state, actions, mutations, getters } from './root';
// modules
import importGame from './modules/import';
import record from './modules/record';
import team from './modules/team';
import user from './modules/user';
import game from './modules/game';
import career from './modules/career';

Vue.use(Vuex);

export default new Vuex.Store({
  state,
  actions,
  mutations,
  getters,
  modules: {
    import: importGame,
    record,
    team,
    user,
    game,
    career,
  },
  // Strict mode deep-walks the whole state tree (~11k PA records) after every
  // commit, adding ~100ms to each one. Opt in with VUE_APP_VUEX_STRICT=true
  // when hunting for mutations outside handlers.
  strict: process.env.VUE_APP_VUEX_STRICT === 'true',
});
