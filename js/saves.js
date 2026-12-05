// Pestana "Saves": adapta un save de Resident Evil 4 (Steam, HD) para que cargue en la cuenta de quien lo usa.
// Pasos: 1) elegir el save que se quiere usar (de la biblioteca o subido), 2) subir el save propio, 3) descargar el nuevo.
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
  var account = null;   // la cuenta de quien usa la pagina (paso 2)
  var source = null;    // el save que quiere usar: { buf, label, button } (paso 1)
  var url = null;       // el archivo ya generado (paso 3)
  var request = 0;      // para quedarse con el ultimo "Use this" si se aprietan varios seguidos

  function load() {
    try {
      var a = JSON.parse(localStorage.getItem(STORE) || 'null');
      return a && a.id > 0 && a.key > 0 ? a : null;
    } catch (e) { return null; }
  }
  function store(a) {
    try { if (a) localStorage.setItem(STORE, JSON.stringify(a)); else localStorage.removeItem(STORE); } catch (e) {}
  }

  // Los textos llevan data-i18n para que cambien solos al cambiar de idioma
  function setText(el, key) { el.setAttribute('data-i18n', key); el.textContent = t(key); }
  function message(id, key) {
    var m = $(id);
    m.hidden = !key;
    if (key) setText(m, key); else { m.removeAttribute('data-i18n'); m.textContent = ''; }
  }

  // El paso 3 es un enlace real al archivo generado: se descarga con un clic normal
  function render() {
    var has = !!account;
    $('saves-setup').hidden = has;
    $('saves-profile').hidden = !has;
    $('saves-path-id').textContent = has ? account.id : '<ID>';
    if (has) {
      var id64 = (BigInt(STEAM64_BASE) + BigInt(account.id)).toString();
      $('saves-id').textContent = account.id;
      $('saves-id64').textContent = id64;
      $('saves-link').href = 'https://steamcommunity.com/profiles/' + id64;
    }

    $('saves-chosen').hidden = !source;
    $('saves-chosen-name').textContent = source ? source.label : '';
    Array.prototype.forEach.call(document.querySelectorAll('.saves-use'), function (b) {
      var on = !!source && source.button === b;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
      setText(b, on ? 'saves.lib.selected' : 'saves.lib.get');
    });

    if (url) { URL.revokeObjectURL(url); url = null; }
    var link = $('saves-download'), ready = !!(account && source);
    if (ready) {
      url = URL.createObjectURL(new Blob([convert(source.buf, account)], { type: 'application/octet-stream' }));
      link.href = url;
    } else {
      link.removeAttribute('href');
    }
    link.classList.toggle('off', !ready);
    link.setAttribute('aria-disabled', String(!ready));
    setText($('saves-state'), ready ? 'saves.s3.ready' : 'saves.s3.wait');
  }

  function choose(buf, label, button) {
    if (!readAccount(buf)) { message('saves-msg1', 'saves.err.own'); return; }
    source = { buf: buf, label: label, button: button || null };
    message('saves-msg1', null);
    render();
  }

  function readFile(input, msgId, done) {
    var file = input.files && input.files[0];
    input.value = ''; // permite elegir el mismo archivo otra vez
    if (!file) return;
    if (file.size !== SIZE) { message(msgId, 'saves.err.size'); return; }
    file.arrayBuffer().then(function (buf) { done(buf, file.name); }, function () { message(msgId, 'saves.err.read'); });
  }

  // Paso 1: archivo propio o de otra persona
  $('saves-pick').onclick = function () { $('saves-target').click(); };
  $('saves-target').onchange = function () {
    request++;
    readFile(this, 'saves-msg1', function (buf, name) { choose(buf, name); });
  };

  // Paso 2: el save de quien usa la pagina
  $('saves-own-btn').onclick = function () { $('saves-own').click(); };
  $('saves-own').onchange = function () {
    readFile(this, 'saves-msg2', function (buf) {
      var a = readAccount(buf);
      if (!a) { message('saves-msg2', 'saves.err.own'); return; }
      account = a; store(a); message('saves-msg2', null); render();
    });
  };
  $('saves-forget').onclick = function () { account = null; store(null); render(); };

  function useShared(path, label, button) {
    var mine = ++request;
    fetch(path).then(function (r) { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }).then(function (buf) {
      if (mine === request) choose(buf, label, button);
    }).catch(function () { message('saves-msg1', 'saves.lib.fail'); });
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
        btn.type = 'button'; btn.className = 'saves-small saves-use';
        btn.setAttribute('aria-label', person.title + ' · ' + item[1]);
        setText(btn, 'saves.lib.get');
        btn.onclick = function () { useShared(person.folder + item[0] + '.sav', person.title + ' · ' + item[1], btn); };
        li.appendChild(name); li.appendChild(btn); list.appendChild(li);
      });
      box.appendChild(list); host.appendChild(box);
    });
  }

  $('saves-copy').onclick = function () {
    var btn = this;
    var done = function (key) {
      setText(btn, key);
      setTimeout(function () { setText(btn, 'saves.copy'); }, 1600);
    };
    try { navigator.clipboard.writeText($('saves-path').textContent).then(function () { done('saves.copied'); }, function () { done('saves.copyFail'); }); }
    catch (e) { done('saves.copyFail'); }
  };

  // El save del torneo va destacado arriba de la biblioteca
  $('saves-tournament').onclick = function () { useShared('saves/tournament.sav', 'Tournament Savefile', this); };

  account = load();
  buildLibrary();
  render();
})();
