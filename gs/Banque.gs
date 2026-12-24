/* =====================================================================
   BUDGET MAISON — Banque.gs (4e fichier du même projet Apps Script)
   Lecture des comptes du foyer, en LECTURE SEULE, par Enable Banking.
   - chaque matin (déclencheur « bq_matin »), sans personne devant l'écran ;
   - à la demande (bouton « Lire mes comptes » de l'application).
   Ajoute les opérations nouvelles à OPERATIONS (classées par les règles),
   contrôle le solde de chaque compte avec celui de la banque.
   Toutes les fonctions sont préfixées bq_.

   Réglages privés (Paramètres du projet > Propriétés du script) :
     BQ_CLE : contenu du fichier .pem de l'application Enable Banking du foyer
   ===================================================================== */
var BQ_APP_ID = '72e242f3-88a2-4ff8-8f57-be0b9c6f10aa';   // identifiant de l'application Enable Banking « Budget Maison »
var BQ_API = 'https://api.enablebanking.com';
var BQ_RETOUR = 'https://budget-maison-v4.pages.dev/';
var BQ_FENETRE = 10;     // jours relus à chaque lecture
var BQ_MAX_AUTO = 4;     // lectures automatiques par jour (règle bancaire)
var BQ_DELAI_S = 60;     // au plus une lecture par minute
var BQ_CONNEXIONS = [
  { id: 'LCL_P', banque: 'LCL', libelle: 'LCL', qui: 'Pierre', motif: /^LCL$/ },
  { id: 'BPGO_P', banque: 'BPGO', libelle: 'Banque Populaire (BPGO)', qui: 'Pierre', motif: /^BANQUE POPULAIRE GRAND OUEST$/ },
  { id: 'BPGO_E', banque: 'BPGO', libelle: 'Banque Populaire (BPGO)', qui: 'Emmanuella', motif: /^BANQUE POPULAIRE GRAND OUEST$/ },
  { id: 'SG_P', banque: 'SG', libelle: 'Société Générale', qui: 'Pierre', motif: /^SOCIETE GENERALE( PARTICULIERS)?$/ },
  { id: 'LBP_P', banque: 'LBP', libelle: 'La Banque Postale', qui: 'Pierre', motif: /^(LA )?BANQUE POSTALE$/ }
];
/**
 * Livrets non transmis par les banques : chaque virement vu sur le compte courant est reporté sur le livret.
 * livret / courant : n° de l'onglet COMPTES ; motif : libellé normalisé ; tiers : autre compte possible du même
 * libellé (le virement n'est reporté que si aucun autre compte suivi n'en est l'origine ou la destination).
 */
var BQ_LIVRETS = [
  { livret: '32497644355', courant: '32119314988', motif: /^VIR (MME AMENAN GOUIN|MME GOUIN AMENAN)\b/ },
  { livret: '32497644355', courant: '33019108299', motif: /^VIR (MME AMENAN GOUIN|MME GOUIN AMENAN)\b/, seul: true },
  { livret: '1233048640L', courant: '0102434C017', motif: /1233048640L|\bLIVRET A\b|^VIREMENT (DE|POUR) (M|MR) GOUIN PIERRE\b/ }
];
var BQ_LU = 'BANQUE_LU';
var BQ_LU_ENTETE = ['Clé', 'Compte', 'Date', 'Opération', 'Lu le'];

/* ---------------- Accès à Enable Banking ---------------- */
function bq_props_() { return PropertiesService.getScriptProperties(); }
function bq_json_(k, d) { try { var v = bq_props_().getProperty(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
function bq_pret_() { return !!(BQ_APP_ID && bq_props_().getProperty('BQ_CLE')); }
function bq_cle_() {
  var brut = bq_props_().getProperty('BQ_CLE');
  if (!brut) throw new Error('Clé de lecture absente (réglage BQ_CLE).');
  if (/BEGIN RSA PRIVATE KEY/.test(brut)) throw new Error('Clé au mauvais format : elle doit commencer par « BEGIN PRIVATE KEY ».');
  var corps = brut.replace(/-----[^-]+-----/g, '').replace(/[^A-Za-z0-9+\/=]/g, '');
  return '-----BEGIN PRIVATE KEY-----\n' + corps.match(/.{1,64}/g).join('\n') + '\n-----END PRIVATE KEY-----\n';
}
function bq_b64_(x) {
  var s = typeof x === 'string' ? Utilities.base64EncodeWebSafe(x, Utilities.Charset.UTF_8) : Utilities.base64EncodeWebSafe(x);
  return s.replace(/=+$/, '');
}
var BQ_JWT_ = null;
function bq_jwt_() {
  if (BQ_JWT_) return BQ_JWT_;
  var t = Math.floor(Date.now() / 1000);
  var a = bq_b64_(JSON.stringify({ typ: 'JWT', alg: 'RS256', kid: BQ_APP_ID })) + '.' +
    bq_b64_(JSON.stringify({ iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat: t, exp: t + 1800 }));
  return (BQ_JWT_ = a + '.' + bq_b64_(Utilities.computeRsaSha256Signature(a, bq_cle_())));
}
/** psu = { ip, ua } : seulement quand l'utilisateur vient d'appuyer lui-même sur le bouton. */
function bq_requete_(methode, chemin, corps, psu) {
  var h = { Authorization: 'Bearer ' + bq_jwt_() };
  if (psu && chemin.indexOf('/accounts/') === 0) { h['Psu-Ip-Address'] = psu.ip; h['Psu-User-Agent'] = psu.ua; }
  var r = { url: BQ_API + chemin, method: methode, muteHttpExceptions: true, headers: h };
  if (corps) { r.contentType = 'application/json'; r.payload = JSON.stringify(corps); }
  return r;
}
function bq_reponse_(r) {
  var code = r.getResponseCode(), txt = r.getContentText();
  if (code < 300) return txt ? JSON.parse(txt) : {};
  var e = new Error(bq_refus_(code, txt)); e.bqCode = code; e.bqExpire = /EXPIRED_SESSION|REVOKED_SESSION|CLOSED_SESSION|WRONG_SESSION_STATUS/.test(txt) || code === 401;
  throw e;
}
function bq_refus_(code, txt) {
  if (code === 429) return 'la banque refuse une nouvelle lecture pour le moment ; réessayez plus tard.';
  if (/EXPIRED_SESSION|REVOKED_SESSION|CLOSED_SESSION/.test(txt)) return 'accord de lecture terminé : à relier de nouveau.';
  if (code >= 500 || /ASPSP_ERROR|ASPSP_TIMEOUT/.test(txt)) return 'la banque ne répond pas pour le moment.';
  return 'réponse ' + code + ' : ' + String(txt).slice(0, 160);
}
function bq_api_(methode, chemin, corps) {
  var q = bq_requete_(methode, chemin, corps), url = q.url; delete q.url;
  return bq_reponse_(UrlFetchApp.fetch(url, q));
}

/* ---------------- Relier une banque (accord de lecture) ---------------- */
function bq_connexion_(id) {
  var c = BQ_CONNEXIONS.filter(function (x) { return x.id === id; })[0];
  if (!c) throw new Error('Banque inconnue.');
  return c;
}
function bq_lien_(id, user) {
  if (!bq_pret_()) throw new Error("La lecture bancaire n'est pas encore installée.");
  var c = bq_connexion_(id), liste = (bq_api_('GET', '/aspsps?country=FR').aspsps || []);
  var a = liste.filter(function (x) { return c.motif.test(BM.norm(x.name).trim()) && (!x.psu_types || x.psu_types.indexOf('personal') !== -1); })[0];
  if (!a) throw new Error(c.libelle + ' introuvable chez Enable Banking.');
  var duree = Math.min(+a.maximum_consent_validity || 180 * 86400, 180 * 86400) - 3600;
  var etat = Utilities.getUuid();
  CacheService.getScriptCache().put('bq_etat_' + etat, id, 1800);
  var r = bq_api_('POST', '/auth', {
    access: { valid_until: new Date(Date.now() + duree * 1000).toISOString() },
    aspsp: { name: a.name, country: 'FR' }, state: etat, redirect_url: BQ_RETOUR, psu_type: 'personal', language: 'fr'
  });
  log_(user, 'Banque', 'Demande de connexion : ' + c.libelle + ' (' + c.qui + ')');
  return { url: r.url };
}
/** Retour de la banque. « state » est un secret à usage unique, valable 30 minutes. */
function bq_retour_(code, state) {
  var cache = CacheService.getScriptCache(), k = 'bq_etat_' + String(state || ''), id = cache.get(k);
  if (!id || !code) return { ok: false, error: 'Lien de connexion expiré ou déjà utilisé : recommencez depuis « Relier ».' };
  cache.remove(k);
  var c = bq_connexion_(id), s = bq_api_('POST', '/sessions', { code: String(code) });
  bq_props_().setProperty('BQ_SESSION_' + id, JSON.stringify({
    id: s.session_id, jusqua: (s.access && s.access.valid_until) || '', le: new Date().toISOString(),
    comptes: (s.accounts || []).map(function (a) {
      var i = a.account_id || {};
      return { uid: a.uid, no: i.iban || (i.other && i.other.identification) || '', type: a.cash_account_type || '' };
    })
  }));
  var n = bq_rattacher_(readComptes_()).liste.filter(function (x) { return x.cx === id; }).length;
  log_(c.qui, 'Banque', c.libelle + ' reliée : ' + (s.accounts || []).length + ' compte(s), ' + n + ' reconnu(s)');
  return { ok: true, libelle: c.libelle, qui: c.qui, comptes: (s.accounts || []).length, reconnus: n };
}

/* ---------------- Rattachement aux comptes du classeur ---------------- */
function bq_no_(s) { return String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, ''); }
/** N° du classeur (« 01184 000781M », « 32019314988 »…) contre IBAN : compte sur 11 caractères, guichet s'il est indiqué. */
function bq_memeCompte_(no, lu) {
  var iban = bq_no_(lu), brut = String(no || '').trim().split(/\s+/), num = bq_no_(brut[brut.length - 1]).replace(/^0+/, '');
  if (num.length < 4) return false;
  if (/^FR\d{2}\d{10}[0-9A-Z]{11}\d{2}$/.test(iban)) {
    if (brut.length > 1 && iban.slice(9, 14) !== bq_no_(brut[0])) return false;
    return iban.slice(14, 25).replace(/^0+/, '') === num;
  }
  return iban.replace(/^0+/, '') === num;
}
function bq_rattacher_(comptes) {
  var pris = {}, liste = [], inconnus = [];
  BQ_CONNEXIONS.forEach(function (cx) {
    var s = bq_json_('BQ_SESSION_' + cx.id, null); if (!s) return;
    (s.comptes || []).forEach(function (a) {
      var c = comptes.filter(function (x) { return bq_memeCompte_(x.no, a.no); })[0];
      if (!c) { if (a.type !== 'CARD') inconnus.push({ banque: cx.libelle, qui: cx.qui, fin: bq_no_(a.no).slice(-6, -2) }); return; }
      if (pris[c.nom] || !c.actif) return; // compte joint vu par deux connexions : lu une seule fois
      pris[c.nom] = true; liste.push({ cx: cx.id, uid: a.uid, compte: c });
    });
  });
  return { liste: liste, inconnus: inconnus };
}

/* ---------------- Mise en forme ---------------- */
function bq_jour_(d) { return Utilities.formatDate(d, 'Europe/Paris', 'yyyy-MM-dd'); }
/** Achat par carte : retire le n° et le nom du porteur ajoutés par la banque (sinon la règle « votre nom » en fait un transfert interne). */
function bq_carte_(s) {
  var m = /^CARTE \d+ CB (.+?) (\d{2}\/\d{2}\/\d{2})(?: CB\w{2}\b.*)?$/i.exec(s);
  if (m) return 'Carte CB ' + m[1] + ' ' + m[2];
  return /^(CARTE|CB|ACHAT|PAIEMENT)\b/i.test(s) ? s.replace(/\s+(?:CB[A-Z]{2}\s+)?(?:M(?:R|ME|LLE)?\.?\s+)?(?:PIERRE|EMMANUELLA|AMENAN)\s+GOUIN$/i, '') : s;
}
function bq_ligne_(t) {
  var mt = Math.abs(Number(t.transaction_amount && t.transaction_amount.amount)), debit = t.credit_debit_indicator === 'DBIT';
  var tiers = (debit ? t.creditor && t.creditor.name : t.debtor && t.debtor.name) || '';
  var ri = t.remittance_information; ri = (Array.isArray(ri) ? ri : [ri]).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  ri = bq_carte_(ri);
  tiers = String(tiers).replace(/\s+/g, ' ').trim();
  var lib = tiers && BM.norm(ri).indexOf(BM.norm(tiers)) === -1 ? (tiers + ' ' + ri).trim() : ri;
  return { date: String(t.booking_date || t.transaction_date || t.value_date || '').slice(0, 10), mt: BM.r2(debit ? -mt : mt),
    lib: (lib || (debit ? 'Dépense sans libellé' : 'Recette sans libellé')).slice(0, 250), ref: String(t.entry_reference || t.transaction_id || '') };
}
/** Solde comptable (jamais un solde « disponible » qui ajoute un découvert autorisé). */
function bq_solde_(balances, aujourdhui) {
  var ordre = ['CLBD', 'ITBD', 'XPCD', 'OTHR', 'VALU'], b = null;
  for (var i = 0; i < ordre.length && !b; i++) b = (balances || []).filter(function (x) { return x.balance_type === ordre[i] && x.balance_amount && (x.balance_amount.currency || 'EUR') === 'EUR'; })[0];
  if (!b || isNaN(Number(b.balance_amount.amount))) return null;
  var d = String(b.reference_date || '').slice(0, 10);
  return { solde: BM.r2(Number(b.balance_amount.amount)), date: d && d <= aujourdhui ? d : aujourdhui, type: b.balance_type };
}
/**
 * Compare les lignes de la banque à celles du classeur (calcul pur, sans écriture).
 * vus : clé de banque -> ID d'opération. Une ligne déjà vue n'est jamais ajoutée de nouveau,
 * même si vous l'avez modifiée ou supprimée. Une ligne nouvelle est rapprochée d'une opération déjà
 * importée par relevé : même compte, même montant, même jour, sinon le plus proche à 5 jours.
 */
function bq_comparer_(lignes, ops, vus) {
  var prises = {}, pool = {}, rang = {}, ajouter = [], relier = [], deplacer = [], presentes = {}, parId = {};
  var plat = function (x) { return BM.norm(x).replace(/[^A-Z0-9]/g, ''); };
  Object.keys(vus).forEach(function (k) { prises[vus[k]] = true; });
  ops.forEach(function (o) { if (!prises[o.id]) { var k = o.compte + '|' + o.mt.toFixed(2); (pool[k] = pool[k] || []).push(o); } });
  var neuves = lignes.filter(function (l) {
    var base = l.compte + '|' + l.date + '|' + l.mt.toFixed(2) + '|' + (l.ref || BM.norm(l.lib).replace(/[^A-Z0-9]/g, ''));
    rang[base] = (rang[base] || 0) + 1; l.cle = base + '|' + rang[base]; presentes[l.cle] = true;
    return !Object.prototype.hasOwnProperty.call(vus, l.cle);
  });
  // La banque change parfois la date d'une opération déjà publiée : l'ancienne ligne a disparu, la même revient à une autre date.
  // L'opération du classeur est alors déplacée, jamais ajoutée une 2e fois.
  ops.forEach(function (o) { parId[o.id] = o; });
  var encoreLa = {}; Object.keys(vus).forEach(function (k) { if (presentes[k]) encoreLa[vus[k]] = true; });
  var orphelines = Object.keys(vus).filter(function (k) { return !presentes[k] && !encoreLa[vus[k]] && parId[vus[k]]; });
  neuves = neuves.filter(function (l) {
    for (var i = 0; i < orphelines.length; i++) {
      var o = parId[vus[orphelines[i]]];
      if (o.compte === l.compte && o.mt === l.mt && plat(o.lib) === plat(l.lib) && Math.abs(BM.diffDays(o.date, l.date)) <= 5) {
        orphelines.splice(i, 1); deplacer.push({ l: l, id: o.id }); relier.push({ l: l, id: o.id }); return false;
      }
    }
    return true;
  });
  var reste = neuves.filter(function (l) {
    var L = pool[l.compte + '|' + l.mt.toFixed(2)] || [];
    for (var i = 0; i < L.length; i++) if (L[i].date === l.date) { relier.push({ l: l, id: L.splice(i, 1)[0].id }); return false; }
    return true;
  });
  reste.forEach(function (l) {
    var L = pool[l.compte + '|' + l.mt.toFixed(2)] || [], best = -1, bd = 99;
    L.forEach(function (o, j) { var x = Math.abs(BM.diffDays(o.date, l.date)); if (x <= 5 && x < bd) { bd = x; best = j; } });
    if (best >= 0) relier.push({ l: l, id: L.splice(best, 1)[0].id }); else ajouter.push(l);
  });
  return { ajouter: ajouter, relier: relier, deplacer: deplacer };
}

/* ---------------- Registre des lignes déjà lues ---------------- */
function bq_feuilleLu_() {
  var s = ss_().getSheetByName(BQ_LU);
  if (!s) { s = ss_().insertSheet(BQ_LU); s.getRange(1, 1, 1, BQ_LU_ENTETE.length).setValues([BQ_LU_ENTETE]); s.getRange('A:D').setNumberFormat('@'); s.setFrozenRows(1); s.hideSheet(); }
  return s;
}
function bq_vus_() {
  var s = bq_feuilleLu_(), n = s.getLastRow() - 1, v = {};
  if (n > 0) s.getRange(2, 1, n, 4).getValues().forEach(function (r) { if (r[0] !== '') v[String(r[0])] = String(r[3]); });
  return v;
}
function bq_noter_(lignes) {
  if (!lignes.length) return;
  var s = bq_feuilleLu_(), now = new Date();
  s.getRange(s.getLastRow() + 1, 1, lignes.length, 5).setValues(lignes.map(function (x) { return [x.l.cle, x.l.compte, x.l.date, x.id, now]; }));
}

/* ---------------- Livrets suivis par les virements ---------------- */
/** Calcul pur : virements lus à la banque à reporter sur un livret. vus : clé « LIVRET|id » déjà traitée. */
function bq_livrets_(ops, comptes, vus, depuis) {
  var nom = function (no) { var c = comptes.filter(function (x) { return bq_no_(x.no) === no && x.actif; })[0]; return c ? c.nom : ''; };
  var ajouter = [], noter = [], pris = {};
  Object.keys(vus).forEach(function (k) { if (/^LIVRET\|/.test(k)) pris[vus[k]] = true; });
  BQ_LIVRETS.forEach(function (r) {
    var liv = nom(r.livret), cou = nom(r.courant); if (!liv || !cou) return;
    ops.forEach(function (o) {
      var cle = 'LIVRET|' + o.id;
      if (o.compte !== cou || o.date < depuis || !/^Lecture bancaire/.test(o.lot) || vus[cle] !== undefined || !r.motif.test(BM.norm(o.lib))) return;
      var oppose = function (x, j) { return Math.abs(x.mt + o.mt) < 0.005 && Math.abs(BM.diffDays(x.date, o.date)) <= j; };
      // Un mouvement opposé déjà expliqué par ce même livret (motif) ne compte pas comme une autre origine
      if (r.seul && ops.some(function (x) { return x.compte !== cou && x.compte !== liv && oppose(x, 3) &&
        !BQ_LIVRETS.some(function (q) { return q.livret === r.livret && nom(q.courant) === x.compte && q.motif.test(BM.norm(x.lib)); }); })) return;
      var l = { cle: cle, compte: liv, date: o.date };
      var deja = ops.filter(function (x) { return x.compte === liv && !pris[x.id] && oppose(x, 5); })[0];
      if (deja) { pris[deja.id] = true; noter.push({ l: l, id: deja.id }); return; }
      l.mt = BM.r2(-o.mt); l.lib = (o.mt < 0 ? 'Virement reçu de ' : 'Virement vers ') + cou; l.comm = 'Reporté automatiquement depuis ' + cou;
      ajouter.push(l);
    });
  });
  return { ajouter: ajouter, noter: noter };
}
function bq_suivreLivrets_(comptes, jour, now, user) {
  var x = bq_livrets_(readOps_(), comptes, bq_vus_(), BM.addDays(jour, -60));
  if (x.ajouter.length) {
    var add = appendOps_(x.ajouter.map(function (l) { return { date: l.date, compte: l.compte, lib: l.lib, mt: l.mt, cat: 'Transfert interne', comm: l.comm, force: true }; }),
      'Suivi des livrets du ' + Utilities.formatDate(now, 'Europe/Paris', 'dd/MM/yyyy HH:mm'), user).added;
    if (add.length !== x.ajouter.length) throw new Error('Livrets : écriture incomplète.');
    add.forEach(function (o, i) { x.noter.push({ l: x.ajouter[i], id: o.id }); });
  }
  bq_noter_(x.noter);
  return x.ajouter.length;
}

/* ---------------- Lecture ---------------- */
function bq_lire_(psu, user) {
  if (!bq_pret_()) throw new Error("La lecture bancaire n'est pas encore installée.");
  var cache = CacheService.getScriptCache();
  if (cache.get('bq_encours')) throw new Error('Une lecture est déjà en cours : réessayez dans une minute.');
  cache.put('bq_encours', '1', 240);
  try {
    var now = new Date(), jour = bq_jour_(now), comptes = readComptes_(), rat = bq_rattacher_(comptes), etat = bq_json_('BQ_ETAT', {});
    var res = { le: now.toISOString(), auto: !psu, ajoutees: 0, parCompte: {}, erreurs: {}, inconnus: rat.inconnus, ajouts: etat.ajouts || null };
    if (!rat.liste.length) throw new Error('Aucune banque reliée pour le moment.');
    if (!psu) bq_props_().setProperty('BQ_AUTO', JSON.stringify({ jour: jour, n: bq_autoFaites_(jour) + 1 }));
    // 1. Soldes et opérations de tous les comptes, demandés en même temps
    var req = [];
    rat.liste.forEach(function (x) {
      var der = x.compte.couvert || BM.addDays(jour, -60), de = BM.addDays(jour, -BQ_FENETRE), av = BM.addDays(der, -5);
      x.de = av < de ? av : de; var mini = BM.addDays(jour, -89); if (x.de < mini) x.de = mini;
      req.push(bq_requete_('get', '/accounts/' + x.uid + '/balances', null, psu), bq_requete_('get', '/accounts/' + x.uid + '/transactions?date_from=' + x.de, null, psu));
    });
    var rep = UrlFetchApp.fetchAll(req), lignes = [];
    rat.liste.forEach(function (x, i) {
      try {
        x.solde = bq_solde_(bq_reponse_(rep[2 * i]).balances, jour);
        var t = bq_reponse_(rep[2 * i + 1]), L = [], tour = 0;
        for (;;) {
          (t.transactions || []).forEach(function (o) {
            if (o.status === 'PDNG' || (o.transaction_amount && o.transaction_amount.currency && o.transaction_amount.currency !== 'EUR')) return;
            var l = bq_ligne_(o); l.prov = !!o.status && o.status !== 'BOOK'; if (!l.date || !l.mt || l.date > jour || l.date < x.de) return;
            l.compte = x.compte.nom; L.push(l);
          });
          if (!t.continuation_key) break;
          if (++tour > 20) throw new Error('trop de pages d\'opérations.');
          var q = bq_requete_('get', '/accounts/' + x.uid + '/transactions?date_from=' + x.de + '&continuation_key=' + encodeURIComponent(t.continuation_key), null, psu), u = q.url; delete q.url;
          t = bq_reponse_(UrlFetchApp.fetch(u, q));
        }
        // Lignes provisoires (annoncées, date et référence encore changeantes) : attendues jusqu'à leur passage définitif
        if (L.some(function (l) { return !l.prov; })) L = L.filter(function (l) { return !l.prov; });
        L.reverse(); // la banque donne la plus récente en premier
        lignes = lignes.concat(L); x.ok = true;
      } catch (e) {
        res.erreurs[x.cx] = e.message; x.erreur = e.message;
        if (e.bqExpire) { var s = bq_json_('BQ_SESSION_' + x.cx, {}); s.expiree = true; bq_props_().setProperty('BQ_SESSION_' + x.cx, JSON.stringify(s)); }
      }
    });
    // 2. Opérations nouvelles
    var cmp = bq_comparer_(lignes, readOps_(), bq_vus_());
    if (cmp.ajouter.length) {
      var add = appendOps_(cmp.ajouter.map(function (l) { return { date: l.date, compte: l.compte, lib: l.lib, mt: l.mt, force: true }; }),
        'Lecture bancaire du ' + Utilities.formatDate(now, 'Europe/Paris', 'dd/MM/yyyy HH:mm'), user).added;
      if (add.length !== cmp.ajouter.length) throw new Error('Écriture incomplète : ' + add.length + ' sur ' + cmp.ajouter.length + '.');
      add.forEach(function (o, i) { cmp.relier.push({ l: cmp.ajouter[i], id: o.id }); });
      res.ajoutees = add.length;
      res.ajouts = { le: now.toISOString(), n: add.length, aClasser: add.filter(function (o) { return BM.isUnclassified(o.cat); }).length };
    }
    cmp.deplacer.forEach(function (x) { patchOps_([x.id], { date: x.l.date }, user); });
    bq_noter_(cmp.relier);
    res.livrets = bq_suivreLivrets_(comptes, jour, now, user);
    // 3. Contrôle du solde : la banque fait foi, tout écart est signalé
    var ops = readOps_();
    rat.liste.forEach(function (x) {
      var n = x.compte.nom, anc = (etat.parCompte || {})[n] || {};
      if (!x.ok) { res.parCompte[n] = Object.assign({}, anc, { cx: x.cx, erreur: x.erreur }); return; }
      var pc = res.parCompte[n] = { cx: x.cx, le: now.toISOString(), solde: null, ecart: 0, ecartLe: anc.ecartLe || '', ecartMt: anc.ecartMt || 0 };
      if (x.solde) {
        pc.solde = x.solde.solde; pc.date = x.solde.date;
        pc.ecart = BM.r2(x.solde.solde - BM.balanceAt(x.compte, x.solde.date, ops));
        if (Math.abs(pc.ecart) >= 0.01) { api_recaler_(n, x.solde.solde, x.solde.date, user, 'solde lu à la banque'); pc.ecartLe = jour; pc.ecartMt = pc.ecart; }
      }
      setCouverture_(n, jour, user);
    });
    bq_props_().setProperty('BQ_ETAT', JSON.stringify(res));
    if (res.ajoutees || res.livrets) { try { buildTableau_(); } catch (e) { /* le tableau se refait à la prochaine synchronisation */ } }
    return res;
  } finally { cache.remove('bq_encours'); }
}
function bq_autoFaites_(jour) { var a = bq_json_('BQ_AUTO', {}); return a.jour === jour ? a.n : 0; }
function bq_psu_(p) {
  if (!p) return null;
  var ip = String(p.ip || '').trim(), ua = String(p.ua || '').replace(/[^\x20-\x7E]/g, '').trim().slice(0, 300);
  var ok = /^(\d{1,3}\.){3}\d{1,3}$/.test(ip) || (ip.indexOf(':') !== -1 && /^[0-9a-fA-F:.]{3,45}$/.test(ip));
  return ok && ua ? { ip: ip, ua: ua } : null;
}
/** Bouton de l'application. */
function bq_lireMaintenant_(psu, user) {
  var e = bq_json_('BQ_ETAT', {});
  if (e.le && Date.now() - new Date(e.le).getTime() < BQ_DELAI_S * 1000) return { banque: bq_etat_(), ajoutees: 0, recent: true };
  var p = bq_psu_(psu);
  if (!p && bq_autoFaites_(bq_jour_(new Date())) >= BQ_MAX_AUTO) throw new Error("Votre appareil n'a pas pu être reconnu et les " + BQ_MAX_AUTO + ' lectures automatiques du jour sont utilisées.');
  var r = bq_lire_(p, user);
  return { banque: bq_etat_(), ajoutees: r.ajoutees };
}
/** Déclencheur du matin. */
function bq_matin() {
  if (!bq_pret_() || !bq_rattacher_(readComptes_()).liste.length) return;
  if (bq_autoFaites_(bq_jour_(new Date())) >= BQ_MAX_AUTO) return;
  bq_lire_(null, 'Banque');
}
/** À lancer une seule fois : lecture chaque matin vers 6 h. */
function bq_installer() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'bq_matin') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('bq_matin').timeBased().atHour(6).nearMinute(10).everyDays(1).inTimezone('Europe/Paris').create();
  bq_feuilleLu_();
  Logger.log('Lecture programmée chaque matin vers 6 h 10. Clé : ' + (bq_props_().getProperty('BQ_CLE') ? 'présente' : 'absente') + '.');
}
/** À lancer après avoir collé la clé : vérifie la clé et les noms des banques. */
function bq_tester() {
  var a = bq_api_('GET', '/application'), l = bq_api_('GET', '/aspsps?country=FR').aspsps || [];
  Logger.log('Clé correcte : ' + a.name);
  BQ_CONNEXIONS.forEach(function (c) {
    var x = l.filter(function (b) { return c.motif.test(BM.norm(b.name).trim()); });
    Logger.log(c.id + ' : ' + (x.map(function (b) { return b.name + ' ' + JSON.stringify(b.psu_types) + ' ' + Math.round(b.maximum_consent_validity / 86400) + ' j ' + JSON.stringify(b.required_psu_headers || []); }).join(' / ') || 'INTROUVABLE'));
  });
}

/* ---------------- État affiché dans l'application ---------------- */
function bq_etat_(tit) {
  var e = bq_json_('BQ_ETAT', {}), ok = tit ? api_comptesOk_(tit) : null, pc = {}, rat = bq_rattacher_(readComptes_()).liste;
  Object.keys(e.parCompte || {}).forEach(function (n) { if (!ok || ok[n]) pc[n] = e.parCompte[n]; });
  return {
    pret: bq_pret_(), le: e.le || '', auto: !!e.auto, ajouts: e.ajouts || null, parCompte: pc, inconnus: tit ? [] : (e.inconnus || []),
    connexions: BQ_CONNEXIONS.filter(function (c) { return !tit || c.qui === tit; }).map(function (c) {
      var s = bq_json_('BQ_SESSION_' + c.id, null), jours = s && s.jusqua ? Math.floor((new Date(s.jusqua).getTime() - Date.now()) / 86400000) : null;
      return { id: c.id, libelle: c.libelle, qui: c.qui, reliee: !!s && !s.expiree && (jours == null || jours >= 0), dejaReliee: !!s, jusqua: s ? String(s.jusqua).slice(0, 10) : '', jours: jours,
        comptes: rat.filter(function (x) { return x.cx === c.id && (!ok || ok[x.compte.nom]); }).map(function (x) { return x.compte.nom; }), erreur: (e.erreurs || {})[c.id] || '' };
    })
  };
}
