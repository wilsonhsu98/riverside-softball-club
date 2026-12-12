<template>
  <div
    class="screenshot-modal"
    :style="{ paddingTop: `${padTop}px`, paddingBottom: `${padBottom}px` }"
    @click.self="$emit('close')"
  >
    <div
      class="wrap"
      :style="
        size
          ? { width: `${size.width}px`, height: `${size.height}px` }
          : { visibility: 'hidden' }
      "
    >
      <div class="mobile-download">{{ $t('msg_mobile_download') }}</div>
      <img :src="src" @load="onLoad" />
      <div class="buttons">
        <i v-if="fileNamePrefix" class="fa fa-download" @click="download"></i>
        <span class="share" @click="$emit('share')">
          <i class="fa fa-facebook-square"></i>
          {{ $t('fb_share') }}
        </span>
      </div>
    </div>
  </div>
</template>

<style lang="scss" scoped>
@import '../scss/variable';

.screenshot-modal {
  position: fixed;
  z-index: 3;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background-color: rgba(0, 0, 0, 0.5);
}
.wrap {
  position: relative;
  flex: none;
}
img {
  display: block;
  width: 100%;
  height: 100%;
}
.buttons {
  position: absolute;
  right: 8px;
  bottom: 8px;
  display: flex;
  align-items: center;
  > * {
    height: 32px;
    line-height: 32px;
    box-sizing: border-box;
    margin-left: 8px;
    cursor: pointer;
    color: white;
    border-radius: 4px;
  }
}
.fa-download {
  width: 32px;
  font-size: 20px;
  text-align: center;
  background-color: $current_user_bgcolor;
}
.share {
  padding: 0 10px;
  white-space: nowrap;
  background-color: #365899;
  .fa-facebook-square {
    font-size: 1.4em;
    vertical-align: middle;
    margin-right: 2px;
  }
}
.mobile-download {
  display: none;
  position: absolute;
  top: -40px;
  left: 0;
  color: #fff;
  white-space: nowrap;
  line-height: 32px;
}
// 條件需與 script 裡的 MOBILE_QUERY 一致
@media only screen and (max-width: 760px), (max-height: 480px) {
  .screenshot-modal {
    align-items: flex-start;
  }
  // 手機：分享貼在圖片右上，提示文字貼在圖片左上
  .buttons {
    top: -40px;
    right: 0;
    bottom: auto;
  }
  .fa-download {
    display: none;
  }
  .mobile-download {
    display: block;
  }
}
</style>

<script>
const MOBILE_QUERY = 'only screen and (max-width: 760px), (max-height: 480px)';
// 圖片上下與螢幕邊緣的間距
const PADDING = 16;
// 手機版圖片上方預留給提示文字與分享按鈕的高度
// （按鈕 32px，上下各留 8px）
const MOBILE_TOP_RESERVE = 48;

export default {
  props: ['src', 'fileNamePrefix', 'width'],
  data() {
    return {
      nat: null,
      vw: window.innerWidth,
      vh: window.innerHeight,
      mobile: window.matchMedia(MOBILE_QUERY).matches,
    };
  },
  computed: {
    padTop() {
      return this.mobile ? MOBILE_TOP_RESERVE : PADDING;
    },
    padBottom() {
      return PADDING;
    },
    // 圖片完整顯示在螢幕內：高度最多是螢幕高度扣掉上下 padding，寬度最多是主內容寬度
    size() {
      if (!this.nat) return null;
      const aspect = this.nat.w / this.nat.h;
      const maxWidth = Math.min(this.width || Infinity, this.vw * 0.95);
      const maxHeight = this.vh - this.padTop - this.padBottom;
      const width = Math.min(maxWidth, maxHeight * aspect);
      return { width: Math.floor(width), height: Math.floor(width / aspect) };
    },
  },
  mounted() {
    window.addEventListener('resize', this.onResize);
  },
  beforeDestroy() {
    window.removeEventListener('resize', this.onResize);
  },
  methods: {
    onResize() {
      this.vw = window.innerWidth;
      this.vh = window.innerHeight;
      this.mobile = window.matchMedia(MOBILE_QUERY).matches;
    },
    onLoad(e) {
      this.nat = { w: e.target.naturalWidth, h: e.target.naturalHeight };
    },
    download() {
      const downloadLink = document.createElement('a');
      downloadLink.download = `${this.fileNamePrefix}_box.png`;
      downloadLink.href = this.src;
      downloadLink.click();
    },
  },
};
</script>
