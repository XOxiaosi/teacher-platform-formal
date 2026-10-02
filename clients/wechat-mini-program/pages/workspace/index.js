const { platformOrigin } = require('../../config');
const { connectionUrl } = require('../../utils/connection');
Page({
  data: { src: connectionUrl(platformOrigin), failed: false },
  onLoad() { if (!this.data.src) this.setData({ failed: true }); },
  onWebError() { this.setData({ failed: true }); },
  retry() { this.setData({ failed: false }); },
  goBack() { wx.navigateBack(); },
});
