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
        :fixedSize="side"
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
    };
  },
  computed: {
    hasPositions() {
      return !!this.positions && Object.keys(this.positions).length > 0;
    },
    // 球場邊長與棒次圖同高（見 starting-player 的 canvasHeight）
    side() {
      return this.players.length * 45 - 3;
    },
  },
  created() {
    this.$store.dispatch('toggleLoading', true);
    this.timer = setTimeout(this.compose, TIMEOUT);
  },
  beforeDestroy() {
    clearTimeout(this.timer);
    this.$store.dispatch('toggleLoading', false);
    if (this.src) URL.revokeObjectURL(this.src);
  },
  methods: {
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
      const { lineup, field } = this;
      if (!lineup) {
        this.$emit('close');
        return;
      }
      const pad = PADDING * SCALE;
      const gap = GAP * SCALE;
      const useField = this.hasPositions && field;
      const canvas = document.createElement('canvas');
      canvas.width =
        pad * 2 + lineup.width + (useField ? gap + field.width : 0);
      canvas.height =
        pad * 2 + Math.max(lineup.height, useField ? field.height : 0);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle =
        window
          .getComputedStyle(document.documentElement)
          .getPropertyValue('--site-bg')
          .trim() || '#222';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(lineup, pad, pad);
      if (useField) ctx.drawImage(field, pad + lineup.width + gap, pad);
      canvas.toBlob(blob => {
        if (!blob) {
          this.$emit('close');
          return;
        }
        this.width = canvas.width / SCALE;
        this.src = URL.createObjectURL(blob);
        this.$store.dispatch('toggleLoading', false);
      }, 'image/png');
    },
  },
};
</script>
