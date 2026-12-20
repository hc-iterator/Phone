(function () {
  var lastSent = 0;
  function api() {
    if (typeof browser !== 'undefined' && browser && browser.runtime) return browser;
    if (typeof chrome !== 'undefined' && chrome && chrome.runtime) return chrome;
    return null;
  }
  function readToken() {
    var host = location.hostname || '';
    if (host === 'platform.deepseek.com') {
      var raw = localStorage.getItem('userToken') || '';
      if (!raw) return { type: 'platform_token', token: '' };
      var v = raw;
      try {
        var j = JSON.parse(raw);
        if (j && typeof j === 'object') v = j.value || j.token || '';
      } catch (e) {}
      return { type: 'platform_token', token: String(v || '') };
    }
    if (host === 'app.clawsgo.cn') {
      return { type: 'clawsgo_token', token: localStorage.getItem('clawsgo_token') || '' };
    }
    return null;
  }
  function check() {
    try {
      var now = Date.now();
      if (now - lastSent < 3000) return;
      lastSent = now;
      var r = readToken();
      if (!r) return;
      var a = api();
      if (!a) return;
      var p = a.runtime.sendNativeMessage('browser', { type: r.type, token: r.token, href: String(location.href) });
      if (p && p.catch) p.catch(function () {});
    } catch (e) {}
  }
  setInterval(check, 700);
  check();
})();
