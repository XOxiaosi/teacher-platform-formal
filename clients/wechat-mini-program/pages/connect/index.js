const { platformOrigin } = require('../../config');
const { connectionUrl } = require('../../utils/connection');
Page({
  data: { available: Boolean(connectionUrl(platformOrigin)) },
  openConnection() { if (this.data.available) wx.navigateTo({ url: '/pages/workspace/index' }); },
  copyConnection() {
    const url = connectionUrl(platformOrigin);
    if (url) wx.setClipboardData({ data: url });
  },
});
