// Pestana "Saves": adapta un save de Resident Evil 4 (Steam, HD) para que cargue en la cuenta de quien lo usa.
// Todo pasa en el navegador: ningun archivo se sube a ningun lado.
//
// El save pesa 1.047.200 bytes y esta atado a la cuenta por dos valores de 4 bytes:
//   - en 0x1E40: el Steam ID corto (el numero de la carpeta Steam\userdata\<numero>)
//   - a 8 bytes del final: un valor propio de cada cuenta que no se sabe calcular, por eso se toma de un save propio
// Metodo descrito por NathanJRollins/re4-save-reattribution-utility.
(function () {
  var SIZE = 1047200, ID_AT = 0x1E40, KEY_AT = SIZE - 8, STORE = 'ditman.saves.account';
  var STEAM64_BASE = '76561197960265728';

  function readAccount(buf) {
    if (!buf || buf.byteLength !== SIZE) return null;
    var v = new DataView(buf), id = v.getUint32(ID_AT, true), key = v.getUint32(KEY_AT, true);
    return id && key ? { id: id, key: key } : null;
  }
  // Devuelve una copia del save elegido con los dos valores de la cuenta; el resto queda byte por byte igual
  function convert(buf, account) {
    var out = buf.slice(0), v = new DataView(out);
    v.setUint32(ID_AT, account.id, true);
    v.setUint32(KEY_AT, account.key, true);
    return out;
  }

  if (typeof module !== 'undefined' && module.exports) { module.exports = { SIZE: SIZE, readAccount: readAccount, convert: convert }; return; }

  // Saves compartidos por la gente. Para sumar a alguien: subir sus archivos a saves/<carpeta>/ y agregar otro bloque aca.
  var LIBRARY = [
    { title: 'Joker Saves', folder: 'saves/jokeruy/', items: [
      ['ng-pro', 'New Game · Professional'],
      ['ng-normal', 'New Game · Normal'],
      ['ng-easy', 'New Game · Easy'],
      ['ng-amateur', 'New Game · Amateur'],
      ['ngplus', 'New Game+'],
      ['ngplus-amateur', 'New Game+ · Amateur'],
      ['nm-pro', 'No Merchant · Professional'],
      ['sw', 'Separate Ways'],
      ['swplus', 'Separate Ways+'],
      ['save-the-dog', 'Save the Dog'],
    ] },
  ];

  var $ = function (id) { return document.getElementById(id); };
  if (!$('saves')) return;
  var account = null, result = null;

  function load() {
    try {
      var a = JSON.parse(localStorage.getItem(STORE) || 'null');
      return a && a.id > 0 && a.key > 0 ? a : null;
    } catch (e) { return null; }
  }
  function store(a) {
    try { if (a) localStorage.setItem(STORE, JSON.stringify(a)); else localStorage.removeItem(STORE); } catch (e) {}
  }

  // Los mensajes llevan data-i18n para que cambien solos al cambiar de idioma
  function message(key, kind, id) {
    var m = $(id || 'saves-msg');
    if (!key) { m.hidden = true; m.removeAttribute('data-i18n'); m.textContent = ''; return; }
    m.setAttribute('data-i18n', key);
    m.textContent = t(key);
    m.className = 'saves-msg ' + (kind || 'ok');
    m.hidden = false;
  }

  function render() {
    var has = !!account;
    $('saves-setup').hidden = has;
    $('saves-profile').hidden = !has;
    $('saves-pick').disabled = !has;
    $('saves-download').hidden = !result;
    $('saves-path-id').textContent = has ? account.id : '<ID>';
    if (has) {
      var id64 = (BigInt(STEAM64_BASE) + BigInt(account.id)).toString();
      $('saves-id').textContent = account.id;
      $('saves-id64').textContent = id64;
      $('saves-link').href = 'https://steamcommunity.com/profiles/' + id64;
    }
  }

  function readFile(input, done) {
    var file = input.files && input.files[0];
    input.value = ''; // permite elegir el mismo archivo otra vez
    if (!file) return;
    if (file.size !== SIZE) { message('saves.err.size', 'bad'); return; }
    file.arrayBuffer().then(done, function () { message('saves.err.read', 'bad'); });
  }

  $('saves-own-btn').onclick = function () { $('saves-own').click(); };
  $('saves-own').onchange = function () {
    readFile(this, function (buf) {
      var a = readAccount(buf);
      if (!a) { message('saves.err.own', 'bad'); return; }
      account = a; result = null; store(a); render(); message('saves.ok.own');
    });
  };
  $('saves-forget').onclick = function () { account = null; result = null; store(null); render(); message(null); };

  $('saves-pick').onclick = function () { $('saves-target').click(); };
  $('saves-target').onchange = function () {
    var input = this, name = input.files && input.files[0] && input.files[0].name;
    result = null; render();
    readFile(input, function (buf) {
      var from = readAccount(buf);
      if (!from) { message('saves.err.own', 'bad'); return; }
      result = convert(buf, account);
      $('saves-source').textContent = name || '';
      render();
      message(from.id === account.id && from.key === account.key ? 'saves.ok.same' : 'saves.ok.ready');
    });
  };

  function download(buf) {
    var url = URL.createObjectURL(new Blob([buf], { type: 'application/octet-stream' }));
    var a = document.createElement('a');
    a.href = url; a.download = 'savegame00.sav';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  $('saves-download').onclick = function () { if (result) download(result); };

  function getShared(url) {
    if (!account) {
      message('saves.lib.need', 'bad', 'saves-lib-msg');
      $('saves-own-btn').scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    fetch(url).then(function (r) { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }).then(function (buf) {
      if (!readAccount(buf)) throw new Error('save no valido');
      download(convert(buf, account));
      message('saves.lib.done', 'ok', 'saves-lib-msg');
    }).catch(function () { message('saves.lib.fail', 'bad', 'saves-lib-msg'); });
  }
  function buildLibrary() {
    var host = $('saves-lib-list');
    LIBRARY.forEach(function (person) {
      var box = document.createElement('details'); box.className = 'saves-person';
      var sum = document.createElement('summary'); sum.textContent = person.title; box.appendChild(sum);
      var list = document.createElement('ul');
      person.items.forEach(function (item) {
        var li = document.createElement('li'), name = document.createElement('span'), btn = document.createElement('button');
        name.textContent = item[1];
        btn.type = 'button'; btn.className = 'saves-small';
        btn.setAttribute('data-i18n', 'saves.lib.get'); btn.textContent = t('saves.lib.get');
        btn.setAttribute('aria-label', t('saves.lib.get') + ' ' + item[1]);
        btn.onclick = function () { getShared(person.folder + item[0] + '.sav'); };
        li.appendChild(name); li.appendChild(btn); list.appendChild(li);
      });
      box.appendChild(list); host.appendChild(box);
    });
  }

  $('saves-copy').onclick = function () {
    var btn = this;
    var done = function (key) {
      btn.setAttribute('data-i18n', key); btn.textContent = t(key);
      setTimeout(function () { btn.setAttribute('data-i18n', 'saves.copy'); btn.textContent = t('saves.copy'); }, 1600);
    };
    try { navigator.clipboard.writeText($('saves-path').textContent).then(function () { done('saves.copied'); }, function () { done('saves.copyFail'); }); }
    catch (e) { done('saves.copyFail'); }
  };

  account = load();
  buildLibrary();
  render();
})();
