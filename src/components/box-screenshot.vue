<template>
  <div
    class="screenshot-modal"
    :style="{ paddingTop: `${pad}px`, paddingBottom: `${pad}px` }"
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
      <div class="mobile-download" :class="{ 'with-share': shareable }">
        {{ $t('msg_mobile_download') }}
      </div>
      <img :src="src" @load="onLoad" />
      <div class="buttons">
        <i v-if="fileNamePrefix" class="fa fa-download" @click="download"></i>
        <span v-if="shareable" class="share" @click="$emit('share')">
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
  top: -32px;
  // 以圖片中心線置中；圖片比文字窄時，文字會往左右兩邊等量超出，不會只往右偏
  left: 50%;
  width: max-content;
  transform: translateX(-50%);
  text-align: center;
  color: #fff;
  white-space: nowrap;
  line-height: 32px;
  // 右邊有分享按鈕時，提示靠左對齊圖片左緣，避免跟分享擠在一起；
  // 這一列上下各留 8px（沒有分享時才貼齊圖片與螢幕頂端）
  &.with-share {
    top: -40px;
    left: 0;
    transform: none;
    text-align: left;
  }
}
// 條件需與 script 裡的 MOBILE_QUERY 一致
@media only screen and (max-width: 760px), (max-height: 480px) {
  // 手機：圖片垂直置中（上下 padding 對稱，上方空間放提示與分享），
  // 分享貼在圖片右上，提示文字在圖片上方水平置中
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
// 手機圖片上方那一列（提示文字、分享按鈕）的高度。
// 有分享按鈕時這一列上下各留 8px，沒有的話緊貼圖片上緣與螢幕頂端。
// 為了讓圖片垂直置中，下方也預留同樣高度。
// 直向、橫向都一樣：圖片高度隨螢幕高度動態調整，只要上方放得下這一列即可
const MOBILE_ROW_HEIGHT = 32;
const MOBILE_SHARE_GAP = 8;

export default {
  props: {
    src: String,
    fileNamePrefix: String,
    // 圖片最寬的 CSS px（例如主內容寬度）
    width: Number,
    // 顯示 FB 分享按鈕
    shareable: { type: Boolean, default: true },
    // 下載檔名：{fileNamePrefix}_{fileNameSuffix}.png
    fileNameSuffix: { type: String, default: 'box' },
  },
  data() {
    return {
      nat: null,
      vw: window.innerWidth,
      vh: window.innerHeight,
      mobile: window.matchMedia(MOBILE_QUERY).matches,
    };
  },
  computed: {
    // 圖片上下與螢幕邊緣的間距（上下相等，圖片才會垂直置中）
    pad() {
      if (!this.mobile) return PADDING;
      return MOBILE_ROW_HEIGHT + (this.shareable ? MOBILE_SHARE_GAP * 2 : 0);
    },
    // 圖片完整顯示在螢幕內：高度最多是螢幕高度扣掉上下 padding，寬度最多是主內容寬度
    size() {
      if (!this.nat) return null;
      const aspect = this.nat.w / this.nat.h;
      const maxWidth = Math.min(this.width || Infinity, this.vw * 0.95);
      const maxHeight = this.vh - this.pad * 2;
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
      downloadLink.download = `${this.fileNamePrefix}_${this.fileNameSuffix}.png`;
      downloadLink.href = this.src;
      downloadLink.click();
    },
  },
};
</script>
