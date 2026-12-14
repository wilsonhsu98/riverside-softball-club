<template>
  <div>
    <!-- 看不見的繪圖區：沿用棒次圖、守位圖現成的 canvas，畫好後交給下面合成 -->
    <div class="renderers">
      <starting-player
        :players="players"
        :displayMode="displayMode"
        @rendered="onLineup"
      />
      <coordination
        v-if="hasPositions"
        :no_track="true"
        :positions="positions"
        :fixedSize="fieldSide"
        @rendered="onField"
      />
    </div>
    <box-screenshot
      v-if="src"
      :src="src"
      :width="width"
      :shareable="false"
      :fileNamePrefix="fileNamePrefix"
      fileNameSuffix="lineup_positions"
      @close="$emit('close')"
    />
  </div>
</template>

<style lang="scss" scoped>
.renderers {
  display: none;
}
</style>

<script>
const SCALE = 2; // 與棒次圖、守位圖的 canvas 解析度一致
const PADDING = 16;
const GAP = 16;
const TIMEOUT = 8000;
// 棒次圖每一列的高度與列距（見 starting-player）：列距 45px，最後一列後面沒有間距 3px
const ROW_PITCH = 45 * SCALE;
const ROW_GAP = 3 * SCALE;
// 直屏時球場最後會縮到跟兩欄清單同寬，先畫大一點，縮小才不會糊
const STACKED_FIELD_SIDE = 520;

const isPortrait = () => window.innerWidth < window.innerHeight;

export default {
  props: ['players', 'positions', 'fileNamePrefix', 'displayMode'],
  data() {
    return {
      lineup: null,
      field: null,
      src: '',
      width: 0,
      composed: false,
      timer: null,
      drawId: 0,
      // 視窗直向時，清單拆兩欄放上面、球場放下面，圖才不會縮得太小
      portrait: isPortrait(),
      // 球場 canvas 的邊長，只在建立時決定一次（coordination 只會畫一次）
      fieldSide: 0,
    };
  },
  computed: {
    hasPositions() {
      return !!this.positions && Object.keys(this.positions).length > 0;
    },
  },
  watch: {
    portrait() {
      // 燈箱開著時轉了方向：用畫好的 canvas 換一種排法重新合成
      if (this.composed && this.lineup) this.draw();
    },
  },
  created() {
    // 並排時球場邊長與棒次圖同高（見 starting-player 的 canvasHeight）
    const sideBySide = this.players.length * 45 - 3;
    this.fieldSide = this.portrait
      ? Math.max(sideBySide, STACKED_FIELD_SIDE)
      : sideBySide;
    this.$store.dispatch('toggleLoading', true);
    this.timer = setTimeout(this.compose, TIMEOUT);
  },
  mounted() {
    window.addEventListener('resize', this.onResize);
  },
  beforeDestroy() {
    window.removeEventListener('resize', this.onResize);
    clearTimeout(this.timer);
    this.drawId += 1; // 還沒畫完的合成不要再寫回來
    this.$store.dispatch('toggleLoading', false);
    if (this.src) URL.revokeObjectURL(this.src);
  },
  methods: {
    onResize() {
      this.portrait = isPortrait();
    },
    onLineup(canvas) {
      this.lineup = canvas;
      this.composeWhenReady();
    },
    onField(canvas) {
      this.field = canvas;
      this.composeWhenReady();
    },
    composeWhenReady() {
      if (this.lineup && (!this.hasPositions || this.field)) this.compose();
    },
    compose() {
      if (this.composed) return;
      this.composed = true;
      clearTimeout(this.timer);
      if (!this.lineup) {
        this.$emit('close');
        return;
      }
      this.draw();
    },
    draw() {
      const { lineup, field } = this;
      const pad = PADDING * SCALE;
      const gap = GAP * SCALE;
      const useField = this.hasPositions && !!field;
      // 清單的列數（由 canvas 高度反推，與實際畫出來的一致）
      const count = Math.round((lineup.height + ROW_GAP) / ROW_PITCH);
      const stacked = useField && this.portrait && count > 1;

      // 每個區塊就是一組 ctx.drawImage 的參數
      const parts = [];
      let width;
      let height;
      if (stacked) {
        // 清單拆兩欄（左欄 1~k 棒、右欄其餘），球場在下面，寬度與兩欄對齊
        const rows = Math.ceil(count / 2);
        const listWidth = lineup.width * 2 + gap;
        const leftHeight = rows * ROW_PITCH - ROW_GAP;
        const rightY = rows * ROW_PITCH;
        const rightHeight = lineup.height - rightY;
        const rightX = pad + lineup.width + gap;
        parts.push(
          [
            lineup,
            0,
            0,
            lineup.width,
            leftHeight,
            pad,
            pad,
            lineup.width,
            leftHeight,
          ],
          [
            lineup,
            0,
            rightY,
            lineup.width,
            rightHeight,
            rightX,
            pad,
            lineup.width,
            rightHeight,
          ],
          [field, pad, pad + leftHeight + gap, listWidth, listWidth],
        );
        width = pad * 2 + listWidth;
        height = pad * 2 + leftHeight + gap + listWidth;
      } else if (useField) {
        // 並排：球場邊長與棒次圖同高
        parts.push(
          [lineup, pad, pad],
          [field, pad + lineup.width + gap, pad, lineup.height, lineup.height],
        );
        width = pad * 2 + lineup.width + gap + lineup.height;
        height = pad * 2 + lineup.height;
      } else {
        parts.push([lineup, pad, pad]);
        width = pad * 2 + lineup.width;
        height = pad * 2 + lineup.height;
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle =
        window
          .getComputedStyle(document.documentElement)
          .getPropertyValue('--site-bg')
          .trim() || '#222';
      ctx.fillRect(0, 0, width, height);
      parts.forEach(args => ctx.drawImage(...args));

      this.drawId += 1;
      const id = this.drawId;
      canvas.toBlob(blob => {
        if (id !== this.drawId) return; // 已被較新的合成取代，或元件已關閉
        if (!blob) {
          this.$emit('close');
          return;
        }
        const previous = this.src;
        this.width = width / SCALE;
        this.src = URL.createObjectURL(blob);
        if (previous) URL.revokeObjectURL(previous);
        this.$store.dispatch('toggleLoading', false);
      }, 'image/png');
    },
  },
};
</script>
