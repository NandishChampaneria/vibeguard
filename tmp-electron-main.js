const em = require('electron/main');
console.log('keys', Object.keys(em).slice(0,10));
console.log('app?', !!em.app, typeof em.app?.whenReady);
