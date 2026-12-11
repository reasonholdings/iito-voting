// ════════════════════════════════════════
// iito members 投票アプリ - GAS API
// ════════════════════════════════════════

const SHEET_VOTES   = '投票データ';
const SHEET_MEMBERS = '会員データ';
const SHEET_EVENTS  = 'イベント';
const SHEET_MODELS  = 'モデル';
const SHEET_GRANTS  = 'プラン付与履歴'; // その月に付与済みのプランを記録
const SHEET_PAYMENTS = '決済履歴';      // 読み込んだ決済CSVの行をすべてためる（会員リストはここから計算する）
const SHEET_ADJUST  = '票の調整';      // 運営が個別に足す票（差し戻し等）：ニックネーム／期／票数／理由／記録日時。その期の付与として扱う（2026-11-22）
const SHEET_OSHI    = '推し設定';      // 会員が選んだ推しモデル（端末をまたいで同じ推しを出すため。2026-11-22）
const SHEET_CONSENT = '同意記録';      // 利用規約・プライバシーポリシーへの同意：ニックネーム／版／同意した画面／日時（2026-11-23）
// 利用規約・プライバシーポリシーの版。規約を改定して全員にもう一度同意してもらうときは、この日付を新しくする
const TERMS_VERSION = '2026-11-25b'; // 2026-11-25b：応援ランキングの内容をSNS等で公開・第三者に提供することを禁止事項（第7条）に追加（全員にもう一度同意してもらう）。 2026-11-24b：モデルがSNS等で会員のニックネーム・票数に触れることがある旨を追加（全員にもう一度同意してもらう）。※日付だけの版名はスプレッドシートが日付に変えるので、末尾に文字を付ける // 2026-11-23b：投票先のモデルへの投票内容の表示を追加（全員にもう一度同意してもらう）
const SHEET_TALENT  = '演者リンク';    // 演者ページの専用リンク：モデルID／モデル名／鍵／有効／発行日時（2026-11-23）
const SHEET_PAID_LOG = '有料投票明細'; // 投票券の購入1件ごとの記録（購入キーで重複を防ぎ、前回の読み込み以降のCSVだけで足していけるようにする。2026-11-26）
const SHEET_PAID    = '有料投票';      // 投票券（有料）の票：イベントID／ニックネーム／モデルID／モデル名／票数／記録日時。管理画面で商品購入CSVを読み込んで保存（2026-11-22）
const SECRET_KEY    = 'iito2026secret'; // HTMLと合わせること

// ── 本人確認・管理者確認（2026-09 セキュリティ強化） ──
// Firebase のWeb APIキー（HTMLの firebaseConfig.apiKey と同じ。公開してよい種類のキー）
const FIREBASE_API_KEY = 'AIzaSyCdeel4Yitk9WmrEHq9o1tFOfnFZ5Rgk8M';
// 移行期間：この時刻までは旧HTMLからの呼び出しも従来どおり受け付ける（新HTMLの公開までのつなぎ）
// 時刻を過ぎると、本人確認・管理者確認が必須になる
const LEGACY_UNTIL = new Date('2026-09-27T21:00:00+09:00').getTime();
// 管理者ログインの有効期間（30日）と、パスワード失敗時のロック（5回失敗で15分）
const ADMIN_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ADMIN_MAX_FAIL = 5;
const ADMIN_LOCK_SEC = 15 * 60;

// ── 暗証番号ログイン（2026-10 追加。Firebaseの確認メールは1日5通までのため置き換え） ──
// 確認コードの差出人。GASを動かすGoogleアカウントのGmailに「他のアドレスから送信」で登録しておくこと
const SENDER_ADDR = 'info@reason.holdings';
const SENDER_NAME = 'iito members';
const SHEET_PINS  = '暗証番号';                       // メール／ニックネーム／salt／ハッシュ／更新時刻（暗証番号そのものは保存しない）
// ログインの有効期間（2026-11-22 変更）：最後に使ってから30日。
//  ただし期限が投票期間（イベントの開始〜終了）に重なる場合は、その投票期間の終了の翌日まで延長する。
//  → 投票期間中は、一度ログインすればログアウトされない
const VOTER_TOKEN_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
const VOTER_TOKEN_EV_GRACE_MS = 24 * 60 * 60 * 1000;
const CODE_TTL_SEC   = 10 * 60;  // 確認コードの有効時間
const CODE_MAX_TRY   = 5;        // 確認コードの入力ミスの上限（超えたらコードは無効）
const CODE_SEND_MAX  = 3;        // 同じメールアドレスへ1時間に送れる確認コードの数
const PIN_MAX_FAIL   = 5;        // 暗証番号を5回間違えたら
const PIN_LOCK_SEC   = 15 * 60;  //   15分ロック

// プランごとの基本持ち票（HTML側の PLANS と必ず一致させること）
// 【2026-12-11 運営判断で元に戻す】票の付与は「毎月1日に、その時点のプランの票を付与」（支払い日ごとの付与はやめる）。
//  支払い日ごとの付与に切り替える月を遠い将来（9999年12月）にして、すべての月で毎月1日の付与（現プランの基本票を最低保証）にする。
//  HTMLの PAY_GRANT_FROM と合わせること
const PAY_GRANT_FROM = 999912;

const PLAN_VOTES = {
  supporter: 12,
  partner:   40,
  producer:  150
};
const DEFAULT_PLAN_VOTES = 40;

// 1セルに入れる最大文字数（GASの上限は約5万字。安全に4万で分割）
const CELL_CHUNK = 40000;

function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents);
    if (data.key !== SECRET_KEY) {
      return corsRes({ ok: false, error: 'unauthorized' });
    }
    return corsRes(handleAction(data.action, data));
  } catch (err) {
    return corsRes({ ok: false, error: err.toString() });
  }
}

function doGet(e) {
  try {
    if (e && e.parameter && e.parameter.d) {
      const data = JSON.parse(decodeURIComponent(e.parameter.d));
      if (data.key !== SECRET_KEY) {
        return corsRes({ ok: false, error: 'unauthorized' });
      }
      return corsRes(handleAction(data.action, data));
    }
  } catch(err) {
    return corsRes({ ok: false, error: err.toString() });
  }
  return corsRes({ ok: true, msg: 'iito API running' });
}

// doPost / doGet 共通のアクション振り分け
//  ・だれでも使える：ping / getEvents / getModels / checkMember / adminLogin / requestPinCode / setPin / pinLogin
//  ・投票者本人（パスコードログインの sessionToken、または旧方式のFirebaseの idToken が必要）：me / saveVote / supporterRank / saveOshi
//  ・管理者（adminLogin で受け取った adminToken が必要）：それ以外すべて
function handleAction(action, data) {
  // だれでも使える
  if (action === 'ping')        return { ok: true, msg: 'pong' };
  if (action === 'getEvents')   return getEvents();
  if (action === 'getModels')   return getModels();
  if (action === 'checkMember') return checkMember(data);
  if (action === 'requestPinCode') return requestPinCode(data);
  if (action === 'setPin')      return setPin(data);
  if (action === 'pinLogin')    return pinLogin(data);
  if (action === 'adminLogin')  return adminLogin(data);
  if (action === 'publicRanking') return publicRanking(data); // ログインなしで見られるモデルのランキング（2026-12-06）
  if (action === 'talentView')  return talentView(data); // 演者ページ（専用リンクの鍵が必要）
  if (action === 'talentAgree') return talentAgree(data); // 演者ページの注意事項への承認を記録
  // 投票者本人
  if (action === 'me')          return getMe(data);
  if (action === 'supporterRank') return supporterRank(data);
  if (action === 'saveVote')    return saveVote(data);
  if (action === 'saveOshi')    return saveMyOshi(data);
  if (action === 'agreeTerms')  return agreeTerms(data);
  // 管理者
  const ADMIN_ACTIONS = {
    getResults: getResults, getTermPlans: getTermPlans, saveMembers: saveMembers, getMembers: getMembers,
    saveEvents: saveEvents, saveModels: saveModels, recordGrants: recordGrants, getGrants: getGrants,
    getOshi: getOshi, changeAdminPw: changeAdminPw, adminLogout: adminLogout,
    appendPayments: appendPayments, getPayments: getPayments,
    getFanOverrides: getFanOverrides, saveFanOverride: saveFanOverride,
    savePaidVotes: savePaidVotes, getPaidVotes: getPaidVotes, addPaidPurchases: addPaidPurchases,
    listTalentKeys: listTalentKeys, issueTalentKey: issueTalentKey, revokeTalentKey: revokeTalentKey
  };
  if (ADMIN_ACTIONS[action]) {
    if (!isLegacy_() && !isAdmin_(data)) return { ok: false, error: 'admin_required' };
    return ADMIN_ACTIONS[action](data);
  }
  return { ok: false, error: 'unknown action' };
}

// 移行期間中か（旧HTMLの呼び出しも受け付ける）
function isLegacy_() { return Date.now() < LEGACY_UNTIL; }

// ════════════════════════════════════════
// 投票者の本人確認（Firebase の idToken を Google に問い合わせてメールアドレスを得る）
//  結果は30分キャッシュする（毎回問い合わせると遅いため）。無効なら null
// ════════════════════════════════════════
function verifyIdToken_(idToken) {
  if (!idToken) return null;
  const cache = CacheService.getScriptCache();
  const key = 'tk_' + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, idToken)).slice(0, 43);
  const hit = cache.get(key);
  if (hit) return hit;
  const res = UrlFetchApp.fetch(
    'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + FIREBASE_API_KEY,
    { method: 'post', contentType: 'application/json', payload: JSON.stringify({ idToken: idToken }), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return null;
  const users = JSON.parse(res.getContentText()).users || [];
  const email = users[0] && users[0].email ? String(users[0].email).trim().toLowerCase() : '';
  if (!email) return null;
  cache.put(key, email, 1800);
  return email;
}

// 会員データから1人分を探す（ニックネームは大文字小文字を区別しない）
// 会員データの「最終決済日」（F列）を 'yyyy-MM-dd' の文字にする（文字で保存しているが、日付になっていても読めるようにする）
function paidAtText_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'Asia/Tokyo', 'yyyy-MM-dd');
  return String(v || '').replace(/^'/, '').trim();
}

function findMember_(nick) {
  const target = String(nick || '').trim().toLowerCase();
  if (!target) return null;
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_MEMBERS);
  if (!sheet || sheet.getLastRow() <= 1) return null;
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 6).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][1]).trim().toLowerCase() === target) {
      return { mid: String(rows[i][0] || ''), nick: String(rows[i][1]).trim(), plan: String(rows[i][2] || 'supporter').trim(),
               email: String(rows[i][3] || '').trim().toLowerCase(), paidAt: paidAtText_(rows[i][5]) };
    }
  }
  return null;
}

// 投票者本人の確認：ログイン証明（sessionToken / idToken）のメールと、会員データのメールが一致するか
//  返り値: { member } または { error }
function authVoter_(data) {
  const m = findMember_(data.nick);
  if (!m) return { error: 'not_member' };
  // 暗証番号ログインの証明を優先。無ければ旧方式（Firebaseのメールリンク）の証明で確かめる
  const email = data.sessionToken ? verifyVoterToken_(data.sessionToken) : verifyIdToken_(data.idToken);
  if (!email) return { error: 'auth_required' };
  if (!m.email || m.email !== email) return { error: 'email_mismatch' };
  return { member: m };
}

// ログイン前の確認：ニックネームとメールアドレスの組み合わせが会員データと一致するか
//  他人の情報は返さない（一致したかどうかと、正式なニックネームだけ）
function checkMember(data) {
  const m = findMember_(data.nick);
  const email = String(data.email || '').trim().toLowerCase();
  if (!m || !email || m.email !== email) return { ok: true, match: false };
  return { ok: true, match: true, nick: m.nick };
}

// ログイン後に、本人の分だけのデータを返す
//  { member:{nick,plan,mid,email}, votes:{evId:{modelId:票数}}, grants:{期:[plan]}, termPlans:{期:plan} }
function getMe(data) {
  const a = authVoter_(data);
  if (a.error) return { ok: false, error: a.error };
  const nick = a.member.nick;
  const rank = { supporter: 1, partner: 2, producer: 3 };
  const votes = {}, termPlans = {};
  SpreadsheetApp.getActiveSpreadsheet().getSheets().forEach(function(sh){
    if (sh.getName().indexOf('投票_') !== 0 || sh.getLastRow() <= 2) return;
    const rows = sh.getRange(3, 1, sh.getLastRow() - 2, 12).getValues();
    rows.forEach(function(r){
      if (String(r[4]).trim() !== nick) return;
      const evId = String(r[1] || '').trim();
      const modelId = String(r[8] || '').trim();
      if (evId && modelId) {
        if (!votes[evId]) votes[evId] = {};
        votes[evId][modelId] = (votes[evId][modelId] || 0) + (Number(r[10]) || 0);
      }
      const plan = String(r[5] || '').trim(), term = String(r[11] || '').trim();
      if (plan && term && (!termPlans[term] || (rank[plan] || 0) > (rank[termPlans[term]] || 0))) termPlans[term] = plan;
    });
  });
  const grants = {};
  const gs = getGrantSheet_();
  if (gs.getLastRow() > 1) {
    gs.getRange(2, 1, gs.getLastRow() - 1, 3).getValues().forEach(function(r){
      if (String(r[0]).trim() !== nick) return;
      const plan = String(r[1]).trim(), term = String(r[2]).trim();
      if (!plan || !term) return;
      if (!grants[term]) grants[term] = [];
      if (grants[term].indexOf(plan) < 0) grants[term].push(plan);
    });
  }
  const res = { ok: true, member: a.member, votes: votes, grants: grants, termPlans: termPlans };
  res.adjusts = adjustsForNick_(nick); // 運営が個別に足した票（差し戻し等）
  const os = readOshiRow_(nick);
  if (os) res.oshi = os.ids; // 推しを保存していれば返す（保存していない会員には返さない＝端末の推しを使う）
  res.termsVer = TERMS_VERSION;
  res.consent = hasConsent_(nick); // false のとき、アプリは同意画面を出す
  const nt = renewVoterToken_(data.sessionToken);
  if (nt) res.token = nt;
  return res;
}

// ════════════════════════════════════════
// 管理者の確認
//  パスワードは「プロジェクトの設定 → スクリプト プロパティ」の ADMIN_PW に保存する（コードやHTMLには書かない）
//  ログインに成功すると adminToken を発行し、30日間有効
// ════════════════════════════════════════
function adminLogin(data) {
  const props = PropertiesService.getScriptProperties();
  const pw = props.getProperty('ADMIN_PW');
  if (!pw) return { ok: false, error: 'admin_pw_not_set' };
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('adm_fail') || 0);
  if (fails >= ADMIN_MAX_FAIL) return { ok: false, error: 'locked', minutes: Math.ceil(ADMIN_LOCK_SEC / 60) };
  if (String(data.pw || '') !== pw) {
    cache.put('adm_fail', String(fails + 1), ADMIN_LOCK_SEC);
    if (fails + 1 >= ADMIN_MAX_FAIL) return { ok: false, error: 'locked', minutes: Math.ceil(ADMIN_LOCK_SEC / 60) };
    return { ok: false, error: 'wrong_pw', remain: ADMIN_MAX_FAIL - fails - 1 };
  }
  cache.remove('adm_fail');
  // 期限切れのトークンを掃除してから、新しいトークンを発行
  const now = Date.now();
  const all = props.getProperties();
  Object.keys(all).forEach(function(k){ if (k.indexOf('ADMTOK_') === 0 && Number(all[k]) < now) props.deleteProperty(k); });
  const token = Utilities.getUuid();
  props.setProperty('ADMTOK_' + token, String(now + ADMIN_TOKEN_TTL_MS));
  return { ok: true, token: token };
}

function isAdmin_(data) {
  const t = String(data.adminToken || '');
  if (!t) return false;
  const exp = Number(PropertiesService.getScriptProperties().getProperty('ADMTOK_' + t) || 0);
  return exp > Date.now();
}

function adminLogout(data) {
  if (data.adminToken) PropertiesService.getScriptProperties().deleteProperty('ADMTOK_' + data.adminToken);
  return { ok: true };
}

// 管理パスワードの変更（変更した端末以外のログインは解除される）
function changeAdminPw(data) {
  const props = PropertiesService.getScriptProperties();
  if (String(data.cur || '') !== props.getProperty('ADMIN_PW')) return { ok: false, error: 'wrong_pw' };
  const next = String(data.next || '');
  if (next.length < 8) return { ok: false, error: 'too_short' };
  props.setProperty('ADMIN_PW', next);
  const all = props.getProperties();
  Object.keys(all).forEach(function(k){ if (k.indexOf('ADMTOK_') === 0 && k !== 'ADMTOK_' + data.adminToken) props.deleteProperty(k); });
  return { ok: true };
}

// ════════════════════════════════════════
// 【初回に1回だけエディタから実行】設定の確認
//  ・外部への問い合わせ（Firebase）とメール送信（Gmail）の許可を求める画面が出るので「許可」する
//  ・実行ログに「すべてOK」と出れば設定完了
// ════════════════════════════════════════
function testSetup() {
  const pw = PropertiesService.getScriptProperties().getProperty('ADMIN_PW');
  Logger.log(pw ? '✓ 管理パスワード(ADMIN_PW)：設定済み（' + pw.length + '文字）' : '✗ 管理パスワード(ADMIN_PW)が未設定です');
  const res = UrlFetchApp.fetch(
    'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + FIREBASE_API_KEY,
    { method: 'post', contentType: 'application/json', payload: JSON.stringify({ idToken: 'test' }), muteHttpExceptions: true });
  const body = res.getContentText();
  const fbOk = body.indexOf('INVALID_ID_TOKEN') >= 0;
  Logger.log(fbOk ? '✓ Firebaseとの接続：OK' : '✗ Firebaseとの接続に失敗：' + body.slice(0, 300));
  const aliasOk = GmailApp.getAliases().map(function(a){ return String(a).toLowerCase(); }).indexOf(SENDER_ADDR) >= 0;
  Logger.log(aliasOk ? '✓ 差出人 ' + SENDER_ADDR + '：Gmailに登録済み' : '✗ 差出人 ' + SENDER_ADDR + ' がGmailの「他のアドレスから送信」に登録されていません');
  Logger.log('  今日あと送れるメール：' + MailApp.getRemainingDailyQuota() + '通');
  Logger.log(pw && fbOk && aliasOk ? '★ すべてOK' : '★ ✗の項目を確認してください');
}

function corsRes(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function jsonRes(obj) { return corsRes(obj); }

// イベントIDから投票シートを取得（なければ作成）L列に「期」を追加
function getVoteSheet(evId, evName) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const safeId = String(evId || 'noevent').replace(/[\\\/\?\*\[\]:]/g, '_').slice(0, 80);
  const sheetName = '投票_' + safeId;
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
    sheet.getRange(1, 1).setValue('イベント名：' + (evName || '') + '（ID: ' + safeId + '）');
    sheet.getRange(1, 1, 1, 12).merge().setFontWeight('bold').setBackground('#2b2b2b').setFontColor('#ffffff');
    sheet.getRange(2, 1, 1, 12).setValues([['タイムスタンプ', 'イベントID', 'イベント名', '会員番号', 'ニックネーム', 'プラン', 'メールアドレス', '推しモデル', '投票先モデルID', '投票先モデル名', '投票数', '期']]);
    sheet.getRange(2, 1, 1, 12).setFontWeight('bold').setBackground('#C9A84C').setFontColor('#ffffff');
    sheet.setFrozenRows(2);
  } else if (evName) {
    sheet.getRange(1, 1).setValue('イベント名：' + evName + '（ID: ' + safeId + '）');
  }
  return sheet;
}

// 会員が存在するか確認（ニックネーム一致）
// 会員データにいるニックネームの一覧（応援ランキングで「ゲスト」表示を決めるため。60秒キャッシュ）
function memberNickSet_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('memnicks');
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  const set = {};
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_MEMBERS);
  if (sheet && sheet.getLastRow() > 1) {
    sheet.getRange(2, 2, sheet.getLastRow() - 1, 1).getValues().forEach(function(r){ const n = String(r[0]).trim(); if (n) set[n] = 1; });
  }
  try { cache.put('memnicks', JSON.stringify(set), 60); } catch (e) {}
  return set;
}
function isMemberValid(nick) {
  if (!nick) return false;
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_MEMBERS);
  if (!sheet || sheet.getLastRow() <= 1) return false;
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 5).getValues();
  return rows.some(function(r){ return String(r[1]).trim() === String(nick).trim(); });
}

// 指定した「期(termId)」で、このニックネームが既に使った票の合計（全イベント横断）
function usedVotesInTerm(nick, termId) {
  if (!termId) return 0;
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheets = ss.getSheets();
  let sum = 0;
  sheets.forEach(function(sh){
    const name = sh.getName();
    if (name.indexOf('投票_') !== 0) return;
    if (sh.getLastRow() <= 2) return;
    const rows = sh.getRange(3, 1, sh.getLastRow() - 2, 12).getValues();
    rows.forEach(function(r){
      if (String(r[4]).trim() !== String(nick).trim()) return;
      if (String(r[11]).trim() !== String(termId).trim()) return;
      sum += Number(r[10]) || 0;
    });
  });
  return sum;
}

// 会員データから、指定ニックネームの現在のプランを取得
function getMemberPlan(nick) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_MEMBERS);
  if (!sheet || sheet.getLastRow() <= 1) return null;
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 5).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][1]).trim() === String(nick).trim()) {
      return String(rows[i][2]).trim(); // C列＝プラン
    }
  }
  return null;
}

// termId '2026年6月期' → 数値 202606（並べ替え用）
function termRankGAS(termId) {
  var m = String(termId || '').match(/^(\d{4})年(\d{1,2})月期$/);
  if (!m) return 0;
  return parseInt(m[1]) * 100 + parseInt(m[2]);
}

// このニックネームが投票したことのある全ての期を、投票記録から集める（年月順）
function listTermsForNick(nick) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheets = ss.getSheets();
  var set = {};
  sheets.forEach(function(sh){
    const name = sh.getName();
    if (name.indexOf('投票_') !== 0) return;
    if (sh.getLastRow() <= 2) return;
    const rows = sh.getRange(3, 1, sh.getLastRow() - 2, 12).getValues();
    rows.forEach(function(r){
      if (String(r[4]).trim() !== String(nick).trim()) return;
      const t = String(r[11]).trim();
      if (t) set[t] = true;
    });
  });
  return Object.keys(set).sort(function(a,b){ return termRankGAS(a) - termRankGAS(b); });
}

// 【繰越判定用】このニックネームが「プラン付与を受けた期」の一覧を返す（＝その期に会員だった証拠）
//  投票記録ベースのlistTermsForNickだけだと「会員だが1票も使わなかった期」を拾えず、
//  未使用の票が繰り越されないバグになるため、付与履歴からも期を集める。
function listGrantTermsForNick(nick) {
  const sh = getGrantSheet_();
  var set = {};
  if (sh.getLastRow() > 1) {
    const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues();
    rows.forEach(function(r){
      if (String(r[0]).trim() !== String(nick).trim()) return;
      const t = String(r[2]).trim();
      if (t) set[t] = true;
    });
  }
  return Object.keys(set);
}

// 【繰越判定用】「その期に会員だった」とみなせる期の一覧
//  ＝ 付与履歴のある期（未投票でも会員）∪ 投票記録のある期（履歴が無い移行期の救済）
function listMemberTermsForNick(nick) {
  var set = {};
  listGrantTermsForNick(nick).forEach(function(t){ set[t] = true; });
  listTermsForNick(nick).forEach(function(t){ set[t] = true; });
  return Object.keys(set).sort(function(a,b){ return termRankGAS(a) - termRankGAS(b); });
}

// 【繰越判定用】指定した期のちょうど1つ前の月の期IDを返す（1月なら前年12月）
//   例: '2026年8月期' → '2026年7月期' / '2026年1月期' → '2025年12月期'
function prevTermIdOfGAS(termId) {
  const mm = String(termId || '').match(/^(\d{4})年(\d{1,2})月期$/);
  if (!mm) return '';
  var y = parseInt(mm[1]), m = parseInt(mm[2]) - 1;
  if (m < 1) { m = 12; y -= 1; }
  return y + '年' + m + '月期';
}

// 前期にこのニックネームが使っていたプランを投票記録から取得（複数あれば上限が大きい方）
function getNickPlanInTerm(nick, termId) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheets = ss.getSheets();
  const rank = { supporter: 1, partner: 2, producer: 3 };
  var best = null;
  sheets.forEach(function(sh){
    const name = sh.getName();
    if (name.indexOf('投票_') !== 0) return;
    if (sh.getLastRow() <= 2) return;
    const rows = sh.getRange(3, 1, sh.getLastRow() - 2, 12).getValues();
    rows.forEach(function(r){
      if (String(r[4]).trim() !== String(nick).trim()) return;
      if (String(r[11]).trim() !== String(termId).trim()) return;
      const p = String(r[5]).trim();
      if (p && (!best || (rank[p] || 0) > (rank[best] || 0))) best = p;
    });
  });
  return best;
}

// このニックネームの「期ごとの使用票」と「期ごとの投票時プラン（上限が大きい方）」を、投票シートを1回読むだけで集める
function usedAndPlanByTermForNick_(nick) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const rank = { supporter: 1, partner: 2, producer: 3 };
  const used = {}, plan = {};
  ss.getSheets().forEach(function(sh){
    if (sh.getName().indexOf('投票_') !== 0) return;
    if (sh.getLastRow() <= 2) return;
    sh.getRange(3, 1, sh.getLastRow() - 2, 12).getValues().forEach(function(r){
      if (String(r[4]).trim() !== String(nick).trim()) return;
      const t = String(r[11]).trim();
      if (!t) return;
      used[t] = (used[t] || 0) + (Number(r[10]) || 0);
      const p = String(r[5]).trim();
      if (p && (!plan[t] || (rank[p] || 0) > (rank[plan[t]] || 0))) plan[t] = p;
    });
  });
  return { used: used, plan: plan };
}

// GAS側で「持ち票上限」を計算する（クライアントのlimitを信用しない）
//  持ち票 ＝ 今月の付与合計 ＋ 前月の残り ＋ 前々月の残り
//   - 今月付与合計 = プラン付与履歴から計算（サポーター12+パートナー40+... の合計）
//     履歴が無い場合は、現在のプランの基本票を最低保証とする（新規加入・移行期の安全策）
//   - 票は「古い繰越から先に」使う（消費順序：前々月の残り → 前月の残り → その月の付与）。2026-11-09 ルールどおりに修正
//     修正前は月ごとに (付与 − 使用) を別々に足していたため、繰越から使った票が翌月にもう一度数えられていた
//   - 前月に会員でなければ繰越は0。前々月の残りは、前々月と前月の両方で会員だったときだけ使える
//   - 画面側の calcCarryBreakdown と同じ計算
// curTermId: 今回投票する期。curPlan: 今回のプラン（会員データの現プラン）
function calcServerLimit(nick, curTermId, curPlan) {
  const curBase = (curPlan && PLAN_VOTES[curPlan] != null) ? PLAN_VOTES[curPlan] : DEFAULT_PLAN_VOTES;
  if (!curTermId) return curBase; // 期が無ければ基本票のみ

  // ① 今月の付与合計（プラン変更で積み上がった票）
  var grantedThis = grantedVotesInTerm_(nick, curTermId);
  // 11月期までは、履歴が無い/現プランがまだ記録されていない場合に現プランの基本票を最低保証する。
  // 2026年12月期からは「支払いが確定した日に付与」のルールなので、最低保証はせず、記録された付与の分だけにする
  if (grantedThis < curBase && termRankGAS(curTermId) < PAY_GRANT_FROM) grantedThis = curBase;
  grantedThis += adjustVotesInTerm_(nick, curTermId); // 運営が個別に足した票（差し戻し等）

  // ② 繰越：前月から、連続して会員だった期を古い方へさかのぼり、1か月ずつ「残り」を計算する
  //  会員実績の判定＝ 付与履歴のある期（未投票でも会員）∪ 投票記録のある期（移行期の救済）。
  const terms = listMemberTermsForNick(nick);
  const memberIn = function(t){ return terms.indexOf(t) >= 0; };
  const prev1 = prevTermIdOfGAS(curTermId);            // 前月
  const prev2 = prev1 ? prevTermIdOfGAS(prev1) : '';   // 前々月
  if (!prev1 || !memberIn(prev1)) return grantedThis;  // 前月に会員でなければ繰越なし
  const chain = [];
  for (var t = prev1; t && memberIn(t) && chain.length < 120; t = prevTermIdOfGAS(t)) chain.unshift(t);
  const up = usedAndPlanByTermForNick_(nick);
  const left = {};
  chain.forEach(function(t, i){
    var g = grantedVotesInTerm_(nick, t);
    if (!g) { const p = up.plan[t]; g = (p && PLAN_VOTES[p] != null) ? PLAN_VOTES[p] : 0; } // 付与履歴が無い月は投票時のプランで代用
    g += adjustVotesInTerm_(nick, t); // 運営が個別に足した票も、その月の付与として繰越の計算に入れる
    left[t] = g;
    var u = up.used[t] || 0;
    // その月に使える財布（古い順）：前々月の残り → 前月の残り → その月の付与
    chain.slice(Math.max(0, i - 2), i + 1).forEach(function(w){ const x = Math.min(left[w], u); left[w] -= x; u -= x; });
  });
  var carry = left[prev1] || 0;
  if (prev2 && chain.indexOf(prev2) >= 0) carry += left[prev2] || 0;
  return grantedThis + carry;
}

// Sheetsに保存されたイベントデータから、指定イベントの開始・終了時刻(ミリ秒)を取得
// 返り値: { start: ms|0, end: ms|0 } 見つからなければ両方0
function getEventWindow(evId) {
  try {
    const events = readBigJson(SHEET_EVENTS);
    if (!Array.isArray(events)) return { start: 0, end: 0 };
    const ev = events.filter(function(e){ return e && e.id === evId; })[0];
    if (!ev) return { start: 0, end: 0 };
    const start = (ev.startDate && ev.startTime) ? new Date(ev.startDate + 'T' + ev.startTime + ':00+09:00').getTime() : 0;
    const end   = (ev.endDate && ev.endTime)   ? new Date(ev.endDate   + 'T' + ev.endTime   + ':00+09:00').getTime() : 0;
    return { start: start, end: end };
  } catch(e) {
    return { start: 0, end: 0 };
  }
}

// 投票データを保存（会員確認＋本人確認＋締切チェック＋繰り越し込み上限チェック）
// ════════════════════════════════════════
// 応援ランキング（2026-11-21 追加）
//  投票画面で「自分が投票したモデルに、いま誰が何票入れているか」の上位5名（ニックネーム・票数）を出す。
//  ・ログインした本人だけが呼べる。本人がこのイベントでプラン票を20票以上入れたモデルの分だけ返す（20票未満なら「あと何票」だけ、入れていないモデルは何も返さない）
//  ・見られる条件はプラン票だけで数える（有料・無料の投票券の票は条件に数えない。2026-11-25）。ランキングの中身はプラン票＋投票券の票の合計で並べる
//  ・返すのはニックネームと票数だけ（メールアドレスや会員番号は返さない）
//  ・リアルタイム表示。同時アクセスに備えて、集計結果を20秒だけキャッシュする
// ════════════════════════════════════════
const SUPPORTER_TOP_N = 5;
const SUPPORTER_MIN_VOTES = 20; // このイベントでそのモデルにプラン票を20票以上入れた人だけが、そのモデルの応援ランキングを見られる（2026-11-21に10票で開始、2026-11-25にプラン票のみ・20票へ変更）
function supporterRank(data) {
  const a = authVoter_(data);
  if (a.error) return { ok: false, error: a.error };
  const me = a.member.nick;
  const evId = String(data.evId || '');
  if (!evId) return { ok: false, error: 'no_event' };
  const agg = supporterAgg_(evId); // { modelId: { name, by: { ニックネーム: 票数 } } }
  const memSet = memberNickSet_();
  const out = [];
  Object.keys(agg).forEach(function(modelId){
    const m = agg[modelId];
    const mine = m.by[me] || 0;
    if (mine <= 0) return; // 本人が票を入れていないモデルは返さない
    const minePlan = (m.plan && m.plan[me]) || 0; // 見られる条件はプラン票だけで数える（2026-11-25）
    // そのモデルの総投票数（全員のプラン票＋有料票の合計）
    var votes = 0;
    Object.keys(m.by).forEach(function(n){ votes += Number(m.by[n]) || 0; });
    if (minePlan < SUPPORTER_MIN_VOTES) {
      // プラン票が20票未満：ランキングの中身は返さず、「プラン票であと何票で見られるか」だけ返す
      out.push({ modelId: modelId, name: m.name, votes: votes, locked: true, mine: minePlan, need: SUPPORTER_MIN_VOTES - minePlan, top: [], me: { rank: 0, count: minePlan } });
      return;
    }
    // 順位は、投票した全員（投票券だけの人も含む）のプラン票＋投票券の票の合計で決める。
    // 名前を出すのは、見られる人（そのモデルにプラン票を20票以上入れた会員）だけ。それ以外の人が上位5位に入ったときは「ゲスト」と表示する（2026-11-25）
    const list = Object.keys(m.by).map(function(n){ return { nick: n, count: m.by[n] }; })
      .filter(function(x){ return x.count > 0; })
      .sort(function(x, y){ return y.count - x.count || (x.nick < y.nick ? -1 : x.nick > y.nick ? 1 : 0); });
    // 同じ票数は同じ順位にする（1位・2位・2位・4位…）
    var rank = 0, prev = null;
    list.forEach(function(x, i){ if (x.count !== prev) { rank = i + 1; prev = x.count; } x.rank = rank; });
    const meRow = list.filter(function(x){ return x.nick === me; })[0];
    out.push({ modelId: modelId, name: m.name, votes: votes, total: list.length,
               top: list.slice(0, SUPPORTER_TOP_N).map(function(x){
                 const named = !!memSet[x.nick] && ((m.plan && m.plan[x.nick]) || 0) >= SUPPORTER_MIN_VOTES;
                 return { nick: named ? x.nick : 'ゲスト', guest: !named, count: x.count, rank: x.rank, me: x.nick === me };
               }),
               me: meRow ? { rank: meRow.rank, count: meRow.count } : null });
  });
  out.sort(function(x, y){ return (y.me ? y.me.count : 0) - (x.me ? x.me.count : 0); }); // 自分が多く入れたモデルを先に
  return { ok: true, models: out, min: SUPPORTER_MIN_VOTES, at: Date.now() };
}
function supporterAgg_(evId) {
  const safeId = String(evId || 'noevent').replace(/[\\\/\?\*\[\]:]/g, '_').slice(0, 80);
  const cache = CacheService.getScriptCache();
  const key = 'srk2_' + Utilities.base64EncodeWebSafe(safeId).slice(0, 200);
  const hit = cache.get(key);
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('投票_' + safeId); // 無ければ作らない
  const agg = {};
  if (sh && sh.getLastRow() > 2) {
    sh.getRange(3, 1, sh.getLastRow() - 2, 12).getValues().forEach(function(r){
      const nick = String(r[4] || '').trim(), modelId = String(r[8] || '').trim(), c = Number(r[10]) || 0;
      if (!nick || !modelId || !c) return;
      if (!agg[modelId]) agg[modelId] = { name: String(r[9] || modelId), by: {}, plan: {} };
      agg[modelId].by[nick] = (agg[modelId].by[nick] || 0) + c;
      agg[modelId].plan[nick] = (agg[modelId].plan[nick] || 0) + c; // プラン票だけの数（見られる条件に使う）
    });
  }
  // 投票券（有料・無料）の票も足す（ランキングの並びはプラン票＋投票券の票の合計。見られる条件はプラン票だけ。2026-11-25）
  paidRows_(evId).forEach(function(p){
    if (!agg[p.modelId]) agg[p.modelId] = { name: p.name || p.modelId, by: {}, plan: {} };
    agg[p.modelId].by[p.nick] = (agg[p.modelId].by[p.nick] || 0) + p.votes;
  });
  try { cache.put(key, JSON.stringify(agg), 20); } catch (e) {} // 大きすぎて入らないときはキャッシュしない
  return agg;
}

// ════════════════════════════════════════
// 投票券（有料）の票（2026-11-22 追加）
//  管理画面で商品購入CSVを読み込み、決済日がイベントの投票期間内の購入を、そのイベントの票として保存する
//  ・保存するのは イベントID／ニックネーム／モデル／票数 だけ（メールアドレス・氏名・住所などは保存しない）
//  ・同じイベントを保存し直すと、そのイベントの行をまるごと入れ替える（二重に足されない）
// ════════════════════════════════════════
function paidSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_PAID);
  if (!sh) {
    sh = ss.insertSheet(SHEET_PAID);
    sh.getRange(1, 1, 1, 7).setValues([['イベントID', 'ニックネーム', 'モデルID', 'モデル名', '票数', '記録日時', '種別']]);
    sh.setFrozenRows(1);
  }
  return sh;
}
function paidRows_(evId) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_PAID);
  const out = [];
  if (sh && sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues().forEach(function(r){
    const ev = String(r[0]).trim(), nick = String(r[1]).trim(), modelId = String(r[2]).trim(), v = Number(r[4]) || 0;
    if (!ev || !nick || !modelId || v <= 0) return;
    if (evId && ev !== String(evId)) return;
    // 種別（G列）：free＝無料の投票券（0円）、それ以外＝有料。古い行（空欄）は有料として扱う（2026-11-23）
    out.push({ evId: ev, nick: nick, modelId: modelId, name: String(r[3] || ''), votes: v, kind: String(r[6] || '').trim() === 'free' ? 'free' : 'paid' });
  });
  // 購入1件ごとの記録（有料投票明細）の票も足す（2026-11-26）
  paidLogRows_().forEach(function(r){
    if (evId && r.evId !== String(evId)) return;
    if (!r.nick || !r.modelId || r.votes <= 0) return;
    out.push({ evId: r.evId, nick: r.nick, modelId: r.modelId, name: r.name, votes: r.votes, kind: r.kind });
  });
  return out;
}
// ── 購入1件ごとの記録（有料投票明細）──
//  列：イベントID／購入キー／決済日時／ニックネーム／モデルID／モデル名／票数／種別／取り込み日時
//  購入キーは「決済日時・メールアドレス・商品名・購入数・金額」から作った目印（メールアドレスそのものは保存しない）
// シートの行数が足りないと書き込みが失敗するので、必要な行まで増やす（新しいシートは1000行しかない。2026-11-26）
function ensureRows_(sh, lastRow) {
  const max = sh.getMaxRows();
  if (lastRow > max) sh.insertRowsAfter(max, lastRow - max + 100);
}
function paidLogSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_PAID_LOG);
  if (!sh) {
    sh = ss.insertSheet(SHEET_PAID_LOG);
    sh.getRange(1, 1, 1, 9).setValues([['イベントID', '購入キー', '決済日時', 'ニックネーム', 'モデルID', 'モデル名', '票数', '種別', '取り込み日時']]);
    sh.setFrozenRows(1);
  }
  return sh;
}
function paidLogRows_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_PAID_LOG);
  if (!sh || sh.getLastRow() <= 1) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 9).getValues().map(function(r){
    return { evId: String(r[0]).trim(), key: String(r[1]).trim(), nick: String(r[3]).trim(), modelId: String(r[4]).trim(),
             name: String(r[5] || ''), votes: Number(r[6]) || 0, kind: String(r[7] || '').trim() === 'free' ? 'free' : 'paid' };
  }).filter(function(r){ return r.evId; });
}
// 投票券の購入を、1件ずつ（購入キーつきで）保存する（2026-11-26）
//  ・data.items：[{ evId, key, date, nick, modelId, name, votes, kind }]
//  ・data.full：CSVに投票期間の全体が入っているイベントのID。これらは、そのイベントの記録をまるごと入れ替える
//  ・それ以外のイベントは、まだ記録にない購入キーの分だけ足す（前回の読み込みと重なった購入は足さない）
//  ・以前の方式（まとめて保存した「有料投票」シートの行）しかないイベントは、重なりを見分けられないため足さずに needFull で返す
//    （一度、期間全体のCSVで読み込むと、それ以降は差分だけで足せるようになる）
function addPaidPurchases(data) {
  const items = (data.items || []).map(function(x){
    return { evId: String(x.evId || '').trim(), key: String(x.key || '').trim().slice(0, 60), date: String(x.date || '').slice(0, 30),
             nick: String(x.nick || '').trim().slice(0, 100), modelId: String(x.modelId || '').trim().slice(0, 100),
             name: String(x.name || '').trim().slice(0, 100), votes: Math.max(0, Math.floor(Number(x.votes) || 0)), kind: x.kind === 'free' ? 'free' : 'paid' };
  }).filter(function(x){ return x.evId && x.key && x.nick && x.modelId && x.votes > 0; });
  const full = {}; (data.full || []).forEach(function(id){ full[String(id)] = 1; });
  const evIds = {}; items.forEach(function(x){ evIds[x.evId] = 1; }); Object.keys(full).forEach(function(id){ evIds[id] = 1; });
  const res = { ok: true, added: {}, dup: {}, replaced: [], needFull: [] };
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const legacy = paidSheet_(), log = paidLogSheet_();
    let legRows = legacy.getLastRow() > 1 ? legacy.getRange(2, 1, legacy.getLastRow() - 1, 7).getValues() : [];
    let logRows = log.getLastRow() > 1 ? log.getRange(2, 1, log.getLastRow() - 1, 9).getValues() : [];
    const now = new Date();
    // 1) 期間全体が入ったイベント：以前の行と明細をまるごと消して入れ替える
    const fullIds = Object.keys(full);
    if (fullIds.length) {
      const legKeep = legRows.filter(function(r){ return !full[String(r[0]).trim()]; });
      const logKeep = logRows.filter(function(r){ return !full[String(r[0]).trim()]; });
      if (legKeep.length !== legRows.length) {
        legacy.getRange(2, 1, legRows.length, 7).clearContent();
        if (legKeep.length) { ensureRows_(legacy, legKeep.length + 1); legacy.getRange(2, 1, legKeep.length, 7).setValues(legKeep); }
        legRows = legKeep;
      }
      if (logKeep.length !== logRows.length) {
        log.getRange(2, 1, logRows.length, 9).clearContent();
        if (logKeep.length) { ensureRows_(log, logKeep.length + 1); log.getRange(2, 1, logKeep.length, 9).setValues(logKeep); }
        logRows = logKeep;
      }
      res.replaced = fullIds;
    }
    // 2) 以前の方式の行しかないイベントは、差分では足せない
    const hasLeg = {}, hasLog = {}, seen = {};
    legRows.forEach(function(r){ hasLeg[String(r[0]).trim()] = 1; });
    logRows.forEach(function(r){ const ev = String(r[0]).trim(); hasLog[ev] = 1; seen[ev + '|' + String(r[1]).trim()] = 1; });
    Object.keys(evIds).forEach(function(ev){ if (!full[ev] && hasLeg[ev] && !hasLog[ev]) res.needFull.push(ev); });
    const blocked = {}; res.needFull.forEach(function(ev){ blocked[ev] = 1; });
    // 3) まだ記録にない購入だけ足す
    const add = [];
    items.forEach(function(x){
      if (blocked[x.evId]) return;
      const k = x.evId + '|' + x.key;
      if (seen[k]) { res.dup[x.evId] = (res.dup[x.evId] || 0) + 1; return; }
      seen[k] = 1;
      add.push([x.evId, x.key, x.date, x.nick, x.modelId, x.name, x.votes, x.kind, now]);
      res.added[x.evId] = (res.added[x.evId] || 0) + 1;
    });
    if (add.length) { const at = log.getLastRow() + 1; ensureRows_(log, at + add.length - 1); log.getRange(at, 1, add.length, 9).setValues(add); }
  } finally { lock.releaseLock(); }
  // 演者ページと応援ランキングのキャッシュを消して、すぐ反映させる
  Object.keys(evIds).forEach(function(ev){
    try { CacheService.getScriptCache().remove('tlv_' + Utilities.base64EncodeWebSafe(ev).slice(0, 200)); } catch (e) {}
    const safeId = ev.replace(/[\\\/\?\*\[\]:]/g, '_').slice(0, 80);
    try { CacheService.getScriptCache().remove('srk2_' + Utilities.base64EncodeWebSafe(safeId).slice(0, 200)); } catch (e) {}
  });
  return res;
}
function savePaidVotes(data) {
  const evId = String(data.evId || '').trim();
  if (!evId) return { ok: false, error: 'no_event' };
  const rows = (data.rows || []).map(function(x){
    return [evId, String(x.nick || '').trim().slice(0, 100), String(x.modelId || '').trim().slice(0, 100),
            String(x.name || '').trim().slice(0, 100), Math.max(0, Math.floor(Number(x.votes) || 0)), new Date(),
            x.kind === 'free' ? 'free' : 'paid'];
  }).filter(function(r){ return r[1] && r[2] && r[4] > 0; });
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = paidSheet_();
    let keep = [];
    if (sh.getLastRow() > 1) {
      keep = sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues().filter(function(r){ return String(r[0]).trim() !== evId; });
      sh.getRange(2, 1, sh.getLastRow() - 1, 7).clearContent();
    }
    if (!String(sh.getRange(1, 7).getValue())) sh.getRange(1, 7).setValue('種別');
    const all = keep.concat(rows);
    if (all.length) { ensureRows_(sh, all.length + 1); sh.getRange(2, 1, all.length, 7).setValues(all); }
    // 以前の方式での保存は「まるごと入れ替え」なので、同じイベントの購入ごとの記録（有料投票明細）も消して二重に数えないようにする（2026-11-26）
    const log = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_PAID_LOG);
    if (log && log.getLastRow() > 1) {
      const lr = log.getRange(2, 1, log.getLastRow() - 1, 9).getValues();
      const lk = lr.filter(function(r){ return String(r[0]).trim() !== evId; });
      if (lk.length !== lr.length) {
        log.getRange(2, 1, lr.length, 9).clearContent();
        if (lk.length) log.getRange(2, 1, lk.length, 9).setValues(lk);
      }
    }
  } finally { lock.releaseLock(); }
  try { CacheService.getScriptCache().remove('tlv_' + Utilities.base64EncodeWebSafe(evId).slice(0, 200)); } catch (e) {}
  // 応援ランキングのキャッシュを消して、すぐ反映させる
  const safeId = evId.replace(/[\\\/\?\*\[\]:]/g, '_').slice(0, 80);
  try { CacheService.getScriptCache().remove('srk2_' + Utilities.base64EncodeWebSafe(safeId).slice(0, 200)); } catch (e) {}
  return { ok: true, saved: rows.length };
}
function getPaidVotes(data) {
  return { ok: true, rows: paidRows_(data && data.evId ? String(data.evId) : '') };
}

function saveVote(data) {
  const evId   = data.evId;
  const evName = data.evName;
  const nick   = data.nick;
  const plan   = data.plan;
  const mid    = data.mid;
  const email  = data.email;
  const oshi   = data.oshi;
  const votes  = data.votes || {};
  const termId = data.termId || '';
  const limit  = data.limit;

  // 1. 会員確認
  if (!isMemberValid(nick)) {
    return { ok: false, error: 'not_member', message: '会員として登録されていません' };
  }
  // 1.2 本人確認：ログインしたメールと、会員データのメールが一致するか
  //     （移行期間中でログイン証明が無い＝旧HTMLからの送信 だけは従来どおり通す）
  if (data.sessionToken || data.idToken || !isLegacy_()) {
    const a = authVoter_(data);
    if (a.error) return { ok: false, error: a.error, message: '本人確認ができませんでした。もう一度ログインしてください' };
  }

  // 1.5 締切チェック（サーバー側）：Sheetsに保存されたイベントの開始・終了時刻で判定
  //     クライアントの申告時刻ではなく、GAS自身の現在時刻とSheetsのイベント設定を使う
  const win = getEventWindow(evId);
  const nowMs = Date.now();
  // グレース（締切ちょうどの送信タイミングずれを吸収）として10秒だけ許容
  if (win.end && nowMs > win.end + 10000) {
    return { ok: false, error: 'ended', message: 'この投票は終了しました' };
  }
  if (win.start && nowMs < win.start - 10000) {
    return { ok: false, error: 'before', message: 'この投票はまだ開始していません' };
  }

  // 2. 今回送信する票の合計
  let incoming = 0;
  Object.keys(votes).forEach(function(k){ incoming += Number(votes[k].count) || 0; });

  // 3. 上限チェック（繰り越し込み）
  //    ★セキュリティ：クライアントから送られる data.limit は信用せず、GAS側で計算する
  const curPlan = getMemberPlan(nick) || plan; // 会員データの現プランを正とする
  const effLimit = calcServerLimit(nick, termId, curPlan);

  let already = 0;
  if (termId) {
    already = usedVotesInTerm(nick, termId);
  } else {
    const sc = getVoteSheet(evId, evName);
    if (sc.getLastRow() > 2) {
      const rows = sc.getRange(3, 1, sc.getLastRow() - 2, 12).getValues();
      rows.forEach(function(r){ if (String(r[4]).trim() === String(nick).trim()) already += Number(r[10]) || 0; });
    }
  }

  if (already + incoming > effLimit) {
    return { ok: false, error: 'over_limit', message: '持ち票の上限を超えています', already: already, incoming: incoming, limit: effLimit };
  }

  // 3.5 イベント上限チェック（1候補あたりの上限票数）
  //     ★クライアントを回避した超過投票を防ぐため、サーバーでも必ず検証する。
  //     「確定済み(この候補) + 今回(この候補) > 上限」ならエラー。他候補には影響しない。
  const perCap = getEventPerModelCap(evId);
  if (perCap > 0) {
    // この会員がこの候補に既に入れている票数（投票シートから集計）
    const priorByModel = usedVotesByModel(evId, nick);
    var capError = null;
    Object.keys(votes).forEach(function(modelId){
      const add = Number(votes[modelId].count) || 0;
      const prior = priorByModel[modelId] || 0;
      if (prior + add > perCap) {
        capError = { modelId: modelId, name: votes[modelId].name || modelId, prior: prior, add: add };
      }
    });
    if (capError) {
      return { ok: false, error: 'over_model_cap', message: 'このイベントは1候補あたり' + perCap + '票までです', cap: perCap, detail: capError };
    }
  }

  // 4. 検証OK → 記録（差分を新しい行で追記）
  const sheet = getVoteSheet(evId, evName);
  const ts = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });

  Object.keys(votes).forEach(function(modelId){
    const v = votes[modelId];
    sheet.appendRow([ts, evId, evName || '', mid || '', nick, plan || '', email || '', oshi || '', modelId, v.name || modelId, v.count, termId]);
  });

  if (Object.keys(votes).length === 0) {
    sheet.appendRow([ts, evId, evName || '', mid || '', nick, plan || '', email || '', oshi || '', '', '(投票なし)', 0, termId]);
  }

  return { ok: true, saved: Object.keys(votes).length };
}

// イベントの「1候補あたりの上限票数」を取得（未設定/無効なら0＝制限なし）
function getEventPerModelCap(evId) {
  try {
    const events = readBigJson(SHEET_EVENTS);
    if (!Array.isArray(events)) return 0;
    const ev = events.filter(function(e){ return e && e.id === evId; })[0];
    if (!ev) return 0;
    const c = parseInt(ev.perModelCap);
    return (!isNaN(c) && c > 0) ? c : 0;
  } catch(e) { return 0; }
}

// 指定イベントで、この会員が「候補者ごとに」既に入れている票数 { modelId: 票数 }
function usedVotesByModel(evId, nick) {
  const result = {};
  const safeId = String(evId || 'noevent').replace(/[\\\/\?\*\[\]:]/g, '_').slice(0, 80);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('投票_' + safeId);
  if (!sheet || sheet.getLastRow() <= 2) return result;
  const rows = sheet.getRange(3, 1, sheet.getLastRow() - 2, 12).getValues();
  rows.forEach(function(r){
    if (String(r[4]).trim() !== String(nick).trim()) return; // 5列目=ニックネーム
    const modelId = String(r[8]).trim();                      // 9列目=投票先モデルID
    if (!modelId) return;
    result[modelId] = (result[modelId] || 0) + (Number(r[10]) || 0); // 11列目=投票数
  });
  return result;
}

// 集計データを取得
function getResults(data) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const evId = data.evId;
  const safeId = String(evId || 'noevent').replace(/[\\\/\?\*\[\]:]/g, '_').slice(0, 80);
  const sheet = ss.getSheetByName('投票_' + safeId);
  if (!sheet || sheet.getLastRow() <= 2) {
    return { ok: true, votes: {} };
  }
  const rows = sheet.getRange(3, 1, sheet.getLastRow() - 2, 12).getValues();
  const voteMap = {};
  rows.forEach(function(row){
    const nick    = row[4];
    const modelId = row[8];
    const count   = Number(row[10]) || 0;
    if (!nick || !modelId) return;
    if (!voteMap[nick]) voteMap[nick] = {};
    voteMap[nick][modelId] = (voteMap[nick][modelId] || 0) + count;
  });
  return { ok: true, votes: voteMap };
}

// 各ニックネームが「各期(termId)」に投票時に使っていたプランを集計して返す
// 返り値: { ok:true, termPlans: { "ニックネーム": { "2026年6月期": "producer", ... }, ... } }
// 同じ期に複数プランの記録がある場合は、票数上限が最も大きいプラン（producer>partner>supporter）を採用する
function getTermPlans() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheets = ss.getSheets();
  const rank = { supporter: 1, partner: 2, producer: 3 };
  const result = {}; // nick -> term -> plan
  sheets.forEach(function(sh){
    const name = sh.getName();
    if (name.indexOf('投票_') !== 0) return;
    if (sh.getLastRow() <= 2) return;
    const rows = sh.getRange(3, 1, sh.getLastRow() - 2, 12).getValues();
    rows.forEach(function(r){
      const nick = String(r[4] || '').trim();
      const plan = String(r[5] || '').trim();  // F列＝プラン
      const term = String(r[11] || '').trim(); // L列＝期
      if (!nick || !plan || !term) return;
      if (!result[nick]) result[nick] = {};
      const cur = result[nick][term];
      // 同じ期に複数プラン記録があれば、上限の大きい方を採用（安全側）
      if (!cur || (rank[plan] || 0) > (rank[cur] || 0)) {
        result[nick][term] = plan;
      }
    });
  });
  return { ok: true, termPlans: result };
}

// 会員データを保存
//  ・同時に2回保存されても行が重なって重複しないよう、ロックをかけて一度に書き込む
//  ・同じ会員（会員番号、無ければニックネーム）が重ねて送られても1行にする
function saveMembers(data) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sheet = ss.getSheetByName(SHEET_MEMBERS);
    if (!sheet) { sheet = ss.insertSheet(SHEET_MEMBERS); }
    const seen = {};
    const rows = [];
    (data.members || []).forEach(function(m){
      const key = m.mid ? 'm:' + m.mid : 'n:' + m.nick;
      if (!m.nick || seen[key]) return;
      seen[key] = true;
      rows.push([m.mid || '', m.nick || '', m.plan || '', m.email || '', m.uid || '', m.paidAt ? "'" + m.paidAt : '']); // 決済日は文字のまま保存（日付に変換させない）
    });
    sheet.clearContents();
    sheet.getRange(1, 1, 1, 6).setValues([['会員番号', 'ニックネーム', 'プラン', 'メールアドレス', 'ユーザーID', '最終決済日']])
      .setFontWeight('bold').setBackground('#C9A84C').setFontColor('#ffffff');
    sheet.setFrozenRows(1);
    if (rows.length) sheet.getRange(2, 1, rows.length, 6).setValues(rows);
    return { ok: true, saved: rows.length };
  } finally {
    lock.releaseLock();
  }
}

// ════════════════════════════════════════
// 決済履歴：読み込んだ決済CSVの行を、重複を除いてすべてためる
//  会員リストは、この履歴全体から「最後の決済日から1か月」などのルールで計算する（画面側 planFromHistory）
//  列: 会員番号 / ニックネーム / プラン / メールアドレス / ユーザーID / タイプ / 決済日時 / 取り込み日時
// ════════════════════════════════════════
// ── 推しの手入力（ファン分析で「わからない」人に、管理者が推しを入力する） ──
//  シート「推し手入力」：ニックネーム／推し／更新日時。管理者だけが読み書きする
const SHEET_FAN = '推し手入力';
function getFanSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_FAN);
  if (!sh) {
    sh = ss.insertSheet(SHEET_FAN);
    sh.getRange(1, 1, 1, 3).setValues([['ニックネーム', '推し', '更新日時']]);
    sh.setFrozenRows(1);
  }
  return sh;
}
function readFanOverrides_(sh) {
  const out = {};
  if (sh.getLastRow() > 1) {
    sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function(r){
      const n = String(r[0] || '').trim(), f = String(r[1] || '').trim();
      if (n && f) out[n] = f;
    });
  }
  return out;
}
function getFanOverrides() {
  return { ok: true, overrides: readFanOverrides_(getFanSheet_()) };
}
// data: { nick, fan }（fan が空なら、その人の手入力を消す）
function saveFanOverride(data) {
  const nick = String(data.nick || '').trim();
  const fan = String(data.fan || '').trim().slice(0, 60);
  if (!nick) return { ok: false, error: 'no_nick' };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = getFanSheet_();
    const last = sh.getLastRow();
    var row = 0;
    if (last > 1) {
      const names = sh.getRange(2, 1, last - 1, 1).getValues();
      for (var i = 0; i < names.length; i++) { if (String(names[i][0]).trim() === nick) { row = i + 2; break; } }
    }
    if (!fan) { if (row) sh.deleteRow(row); }
    else if (row) sh.getRange(row, 2, 1, 2).setValues([[fan, new Date()]]);
    else sh.appendRow([nick, fan, new Date()]);
    return { ok: true, overrides: readFanOverrides_(sh) };
  } finally { lock.releaseLock(); }
}

function getPaySheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_PAYMENTS);
  if (!sh) {
    sh = ss.insertSheet(SHEET_PAYMENTS);
    sh.getRange(1, 1, 1, 8).setValues([['会員番号', 'ニックネーム', 'プラン', 'メールアドレス', 'ユーザーID', 'タイプ', '決済日時', '取り込み日時']]);
    sh.setFrozenRows(1);
  }
  return sh;
}
function payKey_(r) { return [r.mid, r.nick, r.plan, r.type, r.at].map(function(v){ return String(v || '').trim(); }).join('|'); }
function appendPayments(data) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = getPaySheet_();
    const seen = {};
    if (sh.getLastRow() > 1) {
      sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues().forEach(function(r){
        seen[payKey_({ mid: r[0], nick: r[1], plan: r[2], type: r[5], at: r[6] })] = true;
      });
    }
    const now = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm');
    const toAdd = [];
    (data.rows || []).forEach(function(r){
      if (!r || !r.nick) return;
      const k = payKey_(r);
      if (seen[k]) return;
      seen[k] = true;
      toAdd.push([r.mid || '', r.nick, r.plan || '', r.email || '', r.uid || '', r.type || '', r.at ? "'" + r.at : '', "'" + now]);
    });
    if (toAdd.length) sh.getRange(sh.getLastRow() + 1, 1, toAdd.length, 8).setValues(toAdd);
    return { ok: true, added: toAdd.length, total: sh.getLastRow() - 1 };
  } finally {
    lock.releaseLock();
  }
}
function getPayments() {
  const sh = getPaySheet_();
  if (sh.getLastRow() <= 1) return { ok: true, rows: [] };
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues().map(function(r){
    return { mid: String(r[0] || ''), nick: String(r[1] || ''), plan: String(r[2] || ''), email: String(r[3] || ''),
             uid: String(r[4] || ''), type: String(r[5] || ''),
             at: r[6] instanceof Date ? Utilities.formatDate(r[6], 'Asia/Tokyo', 'yyyy-MM-dd HH:mm') : String(r[6] || '') };
  });
  return { ok: true, rows: rows };
}

// 会員データを取得
function getMembers() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_MEMBERS);
  if (!sheet || sheet.getLastRow() <= 1) {
    return { ok: true, members: [] };
  }
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 6).getValues();
  const members = rows
    .filter(function(r){ return r[1]; })
    .map(function(r){ return {
      mid:   r[0] || '',
      nick:  r[1] || '',
      plan:  r[2] || 'supporter',
      email: r[3] || '',
      uid:   r[4] || '',
      paidAt: r[5] instanceof Date ? Utilities.formatDate(r[5], 'Asia/Tokyo', 'yyyy-MM-dd') : String(r[5] || '') // 最終決済日（会員資格の期限の計算に使う）
    }; });
  return { ok: true, members };
}

// ════════════════════════════════════════
// 長いJSON文字列を複数セルに分割して保存／復元する共通ヘルパー
// A1に管理情報、A2以降にチャンクを縦に並べる
// ════════════════════════════════════════
function writeBigJson(sheetName, label, jsonStr) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) { sheet = ss.insertSheet(sheetName); }
  sheet.clearContents();
  // チャンクに分割
  const chunks = [];
  for (let i = 0; i < jsonStr.length; i += CELL_CHUNK) {
    chunks.push(jsonStr.substring(i, i + CELL_CHUNK));
  }
  // 1行目：ラベル＋チャンク数
  sheet.getRange(1, 1).setValue(label + '（JSON分割保存 / ' + chunks.length + 'チャンク）');
  sheet.getRange(1, 1).setFontWeight('bold').setBackground('#C9A84C').setFontColor('#ffffff');
  sheet.getRange(1, 2).setValue(chunks.length); // B1にチャンク数
  // 2行目以降：チャンクを縦に
  if (chunks.length > 0) {
    const values = chunks.map(function(c){ return [c]; });
    sheet.getRange(2, 1, chunks.length, 1).setValues(values);
  }
  return chunks.length;
}

function readBigJson(sheetName) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(sheetName);
  if (!sheet || sheet.getLastRow() < 2) return null;
  const n = Number(sheet.getRange(1, 2).getValue()) || (sheet.getLastRow() - 1);
  if (n <= 0) return null;
  const rows = sheet.getRange(2, 1, n, 1).getValues();
  let str = '';
  rows.forEach(function(r){ str += (r[0] || ''); });
  if (!str) return null;
  try {
    return JSON.parse(str);
  } catch(e) {
    return null;
  }
}

// ════════════════════════════════════════
// イベントデータ（デバイス間同期）
// ════════════════════════════════════════
function saveEvents(data) {
  const events = data.events || [];
  writeBigJson(SHEET_EVENTS, 'イベントデータ', JSON.stringify(events));
  return { ok: true, saved: events.length };
}

function getEvents() {
  const events = readBigJson(SHEET_EVENTS);
  return { ok: true, events: Array.isArray(events) ? events : [] };
}

// ════════════════════════════════════════
// モデルデータ（デバイス間同期）※画像込みで大きくなるので分割保存
// ════════════════════════════════════════
function saveModels(data) {
  const models = data.models || {};
  writeBigJson(SHEET_MODELS, 'モデルデータ', JSON.stringify(models));
  const cnt = ((models.japan || []).length) + ((models.osaka || []).length);
  return { ok: true, saved: cnt };
}

function getModels() {
  const models = readBigJson(SHEET_MODELS);
  if (models && models.japan) {
    return { ok: true, models: models };
  }
  return { ok: true, models: null };
}

// ══════════════════════════════════════════
// プラン付与履歴：その月に「どのプランで投票券を付与したか」を記録
//   列: [ニックネーム, プラン, 期(YYYY年M月期), 記録日時]
//   同じ「ニックネーム×プラン×期」は1回だけ（月1回の付与ルール）
// ══════════════════════════════════════════

// 履歴シートを取得（無ければ作成）
function getGrantSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_GRANTS);
  if (!sh) {
    sh = ss.insertSheet(SHEET_GRANTS);
    sh.appendRow(['ニックネーム', 'プラン', '期', '記録日時']);
  }
  return sh;
}

// プラン付与を記録する（重複は自動でスキップ）
// data.grants = [{nick, plan, term}] の配列
function recordGrants(data) {
  const grants = data.grants || [];
  if (!grants.length) return { ok: true, added: 0 };
  const sh = getGrantSheet_();
  // 既存の「nick|plan|term」をセットにして重複チェック。あわせて「nick|term」ごとの最上位プランも控える
  const rank = { supporter: 1, partner: 2, producer: 3 };
  const existing = {};
  const topRank = {};
  const noteTop = function(nick, term, plan){ const k = nick + '|' + term; if ((rank[plan] || 0) > (topRank[k] || 0)) topRank[k] = rank[plan] || 0; };
  if (sh.getLastRow() > 1) {
    const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues();
    rows.forEach(function(r){
      const n = String(r[0]).trim(), p = String(r[1]).trim(), t = String(r[2]).trim();
      existing[n+'|'+p+'|'+t] = true;
      noteTop(n, t, p);
    });
  }
  const now = new Date();
  const toAdd = [];
  grants.forEach(function(g){
    const nick = String(g.nick||'').trim();
    const plan = String(g.plan||'').trim();
    const term = String(g.term||'').trim();
    if (!nick || !plan || !term) return;
    const key = nick+'|'+plan+'|'+term;
    if (existing[key]) return; // 既に付与済み（同じ月に同じプランは1回だけ）
    // ダウングレードでも付与する（2026-11-18 ルール変更。同じ月にまだもらっていないプランなら記録する）
    existing[key] = true;
    noteTop(nick, term, plan);
    toAdd.push([nick, plan, term, now]);
  });
  if (toAdd.length) {
    sh.getRange(sh.getLastRow()+1, 1, toAdd.length, 4).setValues(toAdd);
  }
  return { ok: true, added: toAdd.length };
}

// 全付与履歴を取得 { nick: { term: [plan, plan, ...] } }
function getGrants() {
  const sh = getGrantSheet_();
  const result = {};
  if (sh.getLastRow() > 1) {
    const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues();
    rows.forEach(function(r){
      const nick = String(r[0]).trim();
      const plan = String(r[1]).trim();
      const term = String(r[2]).trim();
      if (!nick || !plan || !term) return;
      if (!result[nick]) result[nick] = {};
      if (!result[nick][term]) result[nick][term] = [];
      if (result[nick][term].indexOf(plan) < 0) result[nick][term].push(plan);
    });
  }
  // 運営が個別に足した票（差し戻し等）も全員分を返す（管理画面の履歴表示・繰越の計算用）
  const adjusts = {};
  adjustRows_().forEach(function(r){
    const nick = String(r[0]).trim(), term = String(r[1]).trim(), v = Number(r[2]) || 0;
    if (!nick || !term || !v) return;
    ((adjusts[nick] = adjusts[nick] || {})[term] = adjusts[nick][term] || []).push({ votes: v, reason: String(r[3] || '').slice(0, 100) });
  });
  return { ok: true, grants: result, adjusts: adjusts };
}

// ════════════════════════════════════════
// 【管理画面用】各会員の推しモデルを投票シートから取得する
//   推しモデルは投票者のブラウザ(localStorage)にしか無いため、管理画面では表示できない。
//   ただし投票時に投票シートの8列目「推しモデル」へ保存されているので、そこから読み出す。
//   同じ人が複数回投票していれば、最も新しい行（＝最新の推し）を採用する。
//   返り値: { ok:true, oshi:{ ニックネーム: "モデルID,モデルID" } }
//   ※投票したことがある会員のみ対象（未投票の会員は取得できない）
// ════════════════════════════════════════
// ════════════════════════════════════════
// 運営が個別に足す票（差し戻し等。2026-11-22）
//  シート「票の調整」：ニックネーム／期（例 2026年11月期）／票数／理由（マイページに表示）／記録日時
//  その期の付与として扱う（使える期限も同じ＝翌々月の末日まで）。行の追加は運営がシートに直接書く
// ════════════════════════════════════════
function adjustRows_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SHEET_ADJUST);
  if (!sh || sh.getLastRow() <= 1) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues();
}
function adjustVotesInTerm_(nick, term) {
  var sum = 0;
  adjustRows_().forEach(function(r){
    if (String(r[0]).trim() !== String(nick).trim() || String(r[1]).trim() !== String(term).trim()) return;
    sum += Number(r[2]) || 0;
  });
  return sum;
}
function adjustsForNick_(nick) {
  const out = {};
  adjustRows_().forEach(function(r){
    if (String(r[0]).trim() !== String(nick).trim()) return;
    const term = String(r[1]).trim(), v = Number(r[2]) || 0;
    if (!term || !v) return;
    (out[term] = out[term] || []).push({ votes: v, reason: String(r[3] || '').slice(0, 100) });
  });
  return out;
}

// ════════════════════════════════════════
// 推しの保存（端末をまたいで同じ推しを出す。2026-11-22）
//  シート「推し設定」：ニックネーム／推しモデルID（JSON）／推しモデル名／更新日時
// ════════════════════════════════════════
function getOshiSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_OSHI);
  if (!sh) { sh = ss.insertSheet(SHEET_OSHI); sh.appendRow(['ニックネーム', '推しモデルID', '推しモデル名', '更新日時']); }
  return sh;
}
function readOshiRow_(nick) {
  const sh = getOshiSheet_();
  if (sh.getLastRow() <= 1) return null;
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][0]).trim() !== nick) continue;
    var ids = [];
    try { ids = JSON.parse(String(rows[i][1] || '[]')); } catch (e) { ids = []; }
    return { row: i + 2, ids: Array.isArray(ids) ? ids.map(String) : [], names: String(rows[i][2] || '') };
  }
  return null;
}
function saveMyOshi(data) {
  const a = authVoter_(data);
  if (a.error) return { ok: false, error: a.error };
  const nick = a.member.nick;
  var ids = Array.isArray(data.oshi) ? data.oshi : [];
  ids = ids.map(function(x){ return String(x).slice(0, 64); }).filter(function(x){ return x; }).slice(0, 30);
  const names = String(data.names || '').slice(0, 500);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = getOshiSheet_();
    const cur = readOshiRow_(nick);
    const row = [nick, JSON.stringify(ids), names, new Date()];
    if (cur) sh.getRange(cur.row, 1, 1, 4).setValues([row]);
    else sh.appendRow(row);
  } finally { lock.releaseLock(); }
  return { ok: true, oshi: ids };
}

function getOshi() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheets = ss.getSheets();
  const latest = {}; // nick -> { ts: ミリ秒, oshi: '...' }
  sheets.forEach(function(sh){
    if (sh.getName().indexOf('投票_') !== 0) return;
    if (sh.getLastRow() <= 2) return;
    // 3行目以降が実データ（1行目=タイトル, 2行目=見出し）
    // 列: 1=タイムスタンプ, 5=ニックネーム, 8=推しモデル
    const rows = sh.getRange(3, 1, sh.getLastRow() - 2, 8).getValues();
    rows.forEach(function(r){
      const nick = String(r[4]).trim();
      if (!nick) return;
      const oshi = String(r[7] || '').trim();
      if (!oshi) return; // 推し未設定の行は無視（過去の設定を消さない）
      var ts = 0;
      try { ts = (r[0] instanceof Date) ? r[0].getTime() : new Date(r[0]).getTime(); } catch (e) { ts = 0; }
      if (!ts || isNaN(ts)) ts = 0;
      if (!latest[nick] || ts >= latest[nick].ts) latest[nick] = { ts: ts, oshi: oshi };
    });
  });
  const result = {};
  Object.keys(latest).forEach(function(n){ result[n] = latest[n].oshi; });
  // 推し設定シートに保存された推し（端末をまたいだ最新の設定）があれば、そちらを優先する
  const osh = getOshiSheet_();
  if (osh.getLastRow() > 1) {
    osh.getRange(2, 1, osh.getLastRow() - 1, 3).getValues().forEach(function(r){
      const n = String(r[0]).trim(), names = String(r[2] || '').trim();
      if (n && names) result[n] = names;
    });
  }
  return { ok: true, oshi: result };
}

// その月にニックネームが付与された「プラン票の合計」を計算
//   例: サポーター(12)+パートナー(40)+プロデューサー(150) = 202
function grantedVotesInTerm_(nick, term) {
  const sh = getGrantSheet_();
  const PV = PLAN_VOTES; // {supporter:12, partner:40, producer:150}
  let sum = 0;
  const counted = {};
  if (sh.getLastRow() > 1) {
    const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues();
    rows.forEach(function(r){
      if (String(r[0]).trim() !== String(nick).trim()) return;
      if (String(r[2]).trim() !== String(term).trim()) return;
      const plan = String(r[1]).trim();
      if (counted[plan]) return; // 同じプランは1回だけ
      counted[plan] = true;
      sum += (PV[plan] != null ? PV[plan] : 0);
    });
  }
  return sum;
}

// ════════════════════════════════════════
// 暗証番号ログイン
//  ① はじめて／忘れたとき：メールアドレスに6桁の確認コードを送る（requestPinCode）
//  ② コード＋新しい暗証番号を送ると登録され、そのままログインできる（setPin）
//  ③ 次回からはメールアドレス＋暗証番号でログイン（pinLogin）
//  ログインに成功すると sessionToken（署名付き。有効期間は VOTER_TOKEN_IDLE_MS の説明を参照）を返す。暗証番号を変えると古いtokenは使えなくなる
// ════════════════════════════════════════
// 全角（＠・＿など）や空白のゆれをそろえる。会員データ側（CSV）と入力側の両方に同じ処理をかける
function normEmail_(e) { return String(e || '').normalize('NFKC').replace(/[\s\u200B-\u200D\uFEFF]/g, '').toLowerCase(); }

// 会員データからメールアドレスで1人分を探す
function findMemberByEmail_(email) {
  const target = normEmail_(email);
  if (!target) return null;
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_MEMBERS);
  if (!sheet || sheet.getLastRow() <= 1) return null;
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 6).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (normEmail_(rows[i][3]) === target && String(rows[i][1]).trim()) {
      return { mid: String(rows[i][0] || ''), nick: String(rows[i][1]).trim(), plan: String(rows[i][2] || 'supporter').trim(), email: target,
               paidAt: paidAtText_(rows[i][5]) }; // 最終決済日（マイページの「次の付与予定」＝更新日の表示に使う。本人にだけ返す）
    }
  }
  return null;
}

// 署名用の秘密の値（初回に自動で作ってスクリプトプロパティに保存。人が設定する必要はない）
function voterSecret_() {
  const props = PropertiesService.getScriptProperties();
  var s = props.getProperty('VOTER_SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); props.setProperty('VOTER_SECRET', s); }
  return s;
}
function hmac_(text) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(String(text), voterSecret_()));
}
// キャッシュのキー用（メールアドレスをそのままキーにしない）
function emailKey_(email) { return hmac_('key|' + normEmail_(email)).slice(0, 40); }

function getPinSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHEET_PINS);
  if (!sh) {
    sh = ss.insertSheet(SHEET_PINS);
    sh.appendRow(['メールアドレス', 'ニックネーム', 'salt', 'ハッシュ', '更新時刻']);
  }
  return sh;
}
// 暗証番号の登録行を探す → { row, salt, hash, ver } または null
function findPinRow_(email) {
  const sh = getPinSheet_();
  if (sh.getLastRow() <= 1) return null;
  const target = normEmail_(email);
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (normEmail_(rows[i][0]) === target) return { row: i + 2, salt: String(rows[i][2]), hash: String(rows[i][3]), ver: String(rows[i][4]) };
  }
  return null;
}
// 先頭に文字を付けて保存する（スプレッドシートが数値や数式と取り違えないように）
function pinHash_(salt, pin) { return 'h' + hmac_('pin|' + salt + '|' + pin); }

// 暗証番号のルール：4〜6桁の数字。0000・1234 のような分かりやすい番号は不可
function pinProblem_(pin) {
  if (!/^[0-9]{4,6}$/.test(pin)) return 'pin_format';
  if (/^(\d)\1+$/.test(pin)) return 'pin_weak';
  if ('0123456789'.indexOf(pin) >= 0 || '9876543210'.indexOf(pin) >= 0) return 'pin_weak';
  return '';
}

// ログイン証明（sessionToken）を作る：メール｜暗証番号の更新時刻｜期限 に署名
function issueVoterToken_(email, ver) {
  const payload = normEmail_(email) + '|' + ver + '|' + voterTokenExp_(Date.now());
  return Utilities.base64EncodeWebSafe(payload, Utilities.Charset.UTF_8) + '.' + hmac_('tok|' + payload);
}
// 投票期間の一覧 [{start,end}]（ミリ秒）。毎回シートを読まないよう5分キャッシュ
function eventWindows_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('ev_windows');
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  var out = [];
  try {
    const events = readBigJson(SHEET_EVENTS);
    if (Array.isArray(events)) events.forEach(function(ev){
      if (!ev || !ev.startDate || !ev.startTime || !ev.endDate || !ev.endTime) return;
      const s = new Date(ev.startDate + 'T' + ev.startTime + ':00+09:00').getTime();
      const e = new Date(ev.endDate + 'T' + ev.endTime + ':00+09:00').getTime();
      if (s && e && e > s) out.push({ start: s, end: e });
    });
  } catch (e) { out = []; }
  cache.put('ev_windows', JSON.stringify(out), 300);
  return out;
}
// ログイン証明の期限を決める：今から30日。期限が投票期間に重なれば、その終了の翌日まで延ばす
function voterTokenExp_(nowMs) {
  var exp = nowMs + VOTER_TOKEN_IDLE_MS;
  const wins = eventWindows_();
  for (var loop = 0; loop < 10; loop++) {
    var moved = false;
    wins.forEach(function(w){
      if (w.start <= exp && exp < w.end + VOTER_TOKEN_EV_GRACE_MS) { exp = w.end + VOTER_TOKEN_EV_GRACE_MS; moved = true; }
    });
    if (!moved) break;
  }
  return exp;
}
// 使うたびに、ログイン証明の期限を上のルールで付け直した新しい証明を返す（1時間以上ずれるときだけ）。不要なら null
//  authVoter_ で確認済みの証明だけを渡すこと（2026-11-22）
function renewVoterToken_(token) {
  if (!token) return null;
  try {
    const parts = String(token).split('.');
    const payload = Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString('UTF-8');
    if (hmac_('tok|' + payload) !== parts[1]) return null;
    const f = payload.split('|');
    if (f.length !== 3) return null;
    if (Math.abs(voterTokenExp_(Date.now()) - Number(f[2])) < 60 * 60 * 1000) return null;
    return issueVoterToken_(f[0], f[1]);
  } catch (e) { return null; }
}
// ログイン証明を確かめる。正しければメールアドレス、だめなら null
function verifyVoterToken_(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  var payload;
  try { payload = Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString('UTF-8'); } catch (e) { return null; }
  if (hmac_('tok|' + payload) !== parts[1]) return null;
  const f = payload.split('|');
  if (f.length !== 3 || Number(f[2]) < Date.now()) return null;
  const pr = findPinRow_(f[0]);
  if (!pr || pr.ver !== f[1]) return null; // 暗証番号を設定し直したら、古いログインは無効
  return f[0];
}

// ① 確認コードを送る。登録の有無は答えない（他人が会員かどうかを調べられないように）
function requestPinCode(data) {
  const email = normEmail_(data.email);
  if (!email || email.indexOf('@') < 0) return { ok: false, error: 'bad_email' };
  const m = findMemberByEmail_(email);
  if (!m) return { ok: true };
  const cache = CacheService.getScriptCache();
  const key = emailKey_(email);
  const sent = Number(cache.get('pcs_' + key) || 0);
  if (sent >= CODE_SEND_MAX) return { ok: false, error: 'too_many' };
  if (MailApp.getRemainingDailyQuota() < 1) return { ok: false, error: 'mail_quota' };
  const code = String(parseInt(Utilities.getUuid().replace(/-/g, '').slice(0, 12), 16) % 1000000 + 1000000).slice(1); // 6桁（推測されにくい乱数から作る）
  cache.put('pc_' + key, JSON.stringify({ h: hmac_('code|' + email + '|' + code), n: 0 }), CODE_TTL_SEC);
  cache.put('pcs_' + key, String(sent + 1), 60 * 60);
  try {
    GmailApp.sendEmail(email, '【iito members】確認コード',
      m.nick + ' 様\n\n' +
      'iito members 推しモデル投票の確認コードです。\n\n' +
      '　確認コード：' + code + '\n\n' +
      'この番号を投票画面に入力し、パスコードを作ってください（10分間有効）。\n' +
      'お心当たりのない場合は、このメールを破棄してください。\n\n' +
      'iito members 運営',
      { from: SENDER_ADDR, name: SENDER_NAME });
  } catch (e) {
    cache.remove('pc_' + key);
    console.error('確認コードの送信に失敗', e);
    return { ok: false, error: 'send_failed' };
  }
  return { ok: true };
}

// ② 確認コードを確かめて暗証番号を登録し、そのままログインする
function setPin(data) {
  const email = normEmail_(data.email);
  const code = String(data.code || '').trim();
  const pin = String(data.pin || '').trim();
  const cache = CacheService.getScriptCache();
  const key = emailKey_(email);
  const raw = cache.get('pc_' + key);
  if (!raw) return { ok: false, error: 'code_expired' };
  const c = JSON.parse(raw);
  if (c.h !== hmac_('code|' + email + '|' + code)) {
    c.n++;
    if (c.n >= CODE_MAX_TRY) { cache.remove('pc_' + key); return { ok: false, error: 'code_expired' }; }
    cache.put('pc_' + key, JSON.stringify(c), CODE_TTL_SEC);
    return { ok: false, error: 'wrong_code' };
  }
  const bad = pinProblem_(pin);
  if (bad) return { ok: false, error: bad };
  const m = findMemberByEmail_(email);
  if (!m) return { ok: false, error: 'not_member' };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = getPinSheet_();
    const salt = Utilities.getUuid();
    const ver = 'v' + Date.now();
    const row = [email, m.nick, salt, pinHash_(salt, pin), ver];
    const pr = findPinRow_(email);
    if (pr) sh.getRange(pr.row, 1, 1, 5).setValues([row]); else sh.appendRow(row);
    cache.remove('pc_' + key);
    cache.remove('pf_' + key);
    var res = { ok: true, token: issueVoterToken_(email, ver), nick: m.nick };
  } finally {
    lock.releaseLock();
  }
  // 同意の記録は、パスコードの保存が終わってから（同じロックを二重に取らないため）
  if (data.agree === true) recordConsent_(m, 'ログイン画面（はじめて・パスコード作成）', data.ua);
  return res;
}

// ③ メールアドレス＋暗証番号でログイン
function pinLogin(data) {
  const email = normEmail_(data.email);
  const pin = String(data.pin || '').trim();
  const cache = CacheService.getScriptCache();
  const key = emailKey_(email);
  const fails = Number(cache.get('pf_' + key) || 0);
  if (fails >= PIN_MAX_FAIL) return { ok: false, error: 'locked', minutes: Math.ceil(PIN_LOCK_SEC / 60) };
  const m = findMemberByEmail_(email);
  const pr = m ? findPinRow_(email) : null;
  if (!m || !pr || pinHash_(pr.salt, pin) !== pr.hash) {
    cache.put('pf_' + key, String(fails + 1), PIN_LOCK_SEC);
    if (fails + 1 >= PIN_MAX_FAIL) return { ok: false, error: 'locked', minutes: Math.ceil(PIN_LOCK_SEC / 60) };
    return { ok: false, error: 'wrong_pin' };
  }
  cache.remove('pf_' + key);
  if (data.agree === true) recordConsent_(m, 'ログイン画面（パスコードでログイン）', data.ua);
  return { ok: true, token: issueVoterToken_(email, pr.ver), nick: m.nick };
}

// ════════════════════════════════════════
// 利用規約・プライバシーポリシーへの同意（2026-11-23 追加）
//  ・ログイン画面でチェックを入れてログインしたとき、または同意画面で「同意して続ける」を押したときに記録する
//  ・いまの版（TERMS_VERSION）に同意した記録が無い会員には、アプリが同意画面を出す（端末をまたいでも記録はサーバーにあるので、一度だけ）
// ════════════════════════════════════════
// 同意の記録（証拠として残す。同意のたびに1行ずつ追加し、消したり書き換えたりしない）
//  列：日時／会員番号／ニックネーム／メールアドレス／規約の版／同意した画面／端末（ブラウザの情報）
const CONSENT_HEAD = ['日時', '会員番号', 'ニックネーム', 'メールアドレス', '規約の版', '同意した画面', '端末'];
function consentSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_CONSENT);
  if (sh && String(sh.getRange(1, 1).getValue()) === 'ニックネーム') {
    // 旧い形（ニックネーム／版／同意した画面／日時）のシートがあれば、新しい形に移し替える（記録は消さない）
    const old = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues() : [];
    sh.setName(SHEET_CONSENT + '（旧）');
    sh = null;
    const ns = ss.insertSheet(SHEET_CONSENT);
    ns.getRange(1, 1, 1, CONSENT_HEAD.length).setValues([CONSENT_HEAD]); ns.setFrozenRows(1);
    if (old.length) ns.getRange(2, 1, old.length, CONSENT_HEAD.length).setValues(old.map(function(r){ return [r[3], '', r[0], '', r[1], r[2], '']; }));
    return ns;
  }
  if (!sh) {
    sh = ss.insertSheet(SHEET_CONSENT);
    sh.getRange(1, 1, 1, CONSENT_HEAD.length).setValues([CONSENT_HEAD]); sh.setFrozenRows(1);
  }
  return sh;
}
function hasConsent_(nick) {
  const sh = consentSheet_();
  if (sh.getLastRow() <= 1) return false;
  const rows = sh.getRange(2, 3, sh.getLastRow() - 1, 3).getValues(); // ニックネーム／メールアドレス／規約の版
  for (var i = rows.length - 1; i >= 0; i--) {
    if (String(rows[i][0]).trim() === String(nick).trim() && consentVer_(rows[i][2]) === TERMS_VERSION) return true;
  }
  return false;
}
// 版の値をそろえる：「2026-11-23」のような版は、スプレッドシートが日付に変えてしまうため、日付なら元の文字に戻して比べる（2026-11-24 修正）
function consentVer_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'Asia/Tokyo', 'yyyy-MM-dd');
  return String(v || '').trim();
}
// 同意したら必ず1行残す（ログインのたびの同意も、それぞれ記録する）
function recordConsent_(member, via, ua) {
  if (!member || !member.nick) return;
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    // 版は文字として書き込む（先頭の ' で日付への自動変換を防ぐ）
    consentSheet_().appendRow([new Date(), String(member.mid || ''), member.nick, String(member.email || ''),
                               "'" + TERMS_VERSION, via, String(ua || '').slice(0, 300)]);
  } finally { lock.releaseLock(); }
}
function agreeTerms(data) {
  const a = authVoter_(data);
  if (a.error) return { ok: false, error: a.error };
  if (data.agree !== true) return { ok: false, error: 'not_agreed' };
  recordConsent_(a.member, '同意画面', data.ua);
  return { ok: true, termsVer: TERMS_VERSION };
}


// ════════════════════════════════════════
// 演者ページ（2026-11-23 追加）
//  演者（モデル本人）が、専用リンクから自分の順位・全体のランキング・投票者一覧を見るためのページ（talent.html）。
//  ・専用リンクの鍵は、管理者が talent.html?admin=1 から発行・停止する（シート「演者リンク」）
//  ・読むだけで、票の記録には一切書き込まない
//  ・会員でない人（投票券だけを買った人など）は、応援ランキングと同じく「ゲスト」と表示する
// ════════════════════════════════════════
function talentSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_TALENT);
  if (!sh) {
    sh = ss.insertSheet(SHEET_TALENT);
    sh.getRange(1, 1, 1, 5).setValues([['モデルID', 'モデル名', '鍵', '有効', '発行日時']]);
    sh.setFrozenRows(1);
  }
  return sh;
}
// モデルの一覧（画像は除く）
function talentModels_() {
  const m = readBigJson(SHEET_MODELS) || {};
  return [].concat(m.japan || [], m.osaka || []).map(function(x){
    return { id: String(x.id || ''), name: String(x.name || ''), hidden: !!x.hidden };
  }).filter(function(x){ return x.id; });
}
function talentRows_() {
  const sh = talentSheet_();
  if (sh.getLastRow() <= 1) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues().map(function(r, i){
    return { row: i + 2, modelId: String(r[0]).trim(), name: String(r[1]), key: String(r[2]).trim(), active: r[3] === true || String(r[3]).toUpperCase() === 'TRUE', at: r[4] };
  });
}
// 管理者：モデルごとのリンクの状態
function listTalentKeys() {
  const rows = talentRows_();
  return { ok: true, models: talentModels_().map(function(m){
    const r = rows.filter(function(x){ return x.modelId === m.id; })[0];
    return { id: m.id, name: m.name, hidden: m.hidden, key: r && r.active ? r.key : '', active: !!(r && r.active) };
  }) };
}
// 管理者：リンクを発行（すでにあれば作り直す＝古いリンクは使えなくなる）
function issueTalentKey(data) {
  const id = String(data.modelId || '').trim();
  const m = talentModels_().filter(function(x){ return x.id === id; })[0];
  if (!m) return { ok: false, error: 'no_model' };
  const key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = talentSheet_();
    const r = talentRows_().filter(function(x){ return x.modelId === id; })[0];
    const row = [id, m.name, key, true, new Date()];
    if (r) sh.getRange(r.row, 1, 1, 5).setValues([row]); else sh.appendRow(row);
  } finally { lock.releaseLock(); }
  try { CacheService.getScriptCache().remove('tlk_' + id); } catch (e) {}
  return { ok: true, modelId: id, key: key };
}
// 管理者：リンクを止める
function revokeTalentKey(data) {
  const id = String(data.modelId || '').trim();
  const r = talentRows_().filter(function(x){ return x.modelId === id; })[0];
  if (r) talentSheet_().getRange(r.row, 4).setValue(false);
  return { ok: true };
}
function talentByKey_(key) {
  key = String(key || '').trim();
  if (!/^[0-9a-f]{64}$/.test(key)) return null;
  const r = talentRows_().filter(function(x){ return x.active && x.key === key; })[0];
  return r || null;
}
function evTime_(d, t) { return d && t ? new Date(d + 'T' + t + ':00+09:00').getTime() : 0; }
// イベントごとの集計（プラン票・無料・有料、投票者ごとの内訳）。30秒キャッシュ
function talentAgg_(evId) {
  const cache = CacheService.getScriptCache();
  const ck = 'tlv_' + Utilities.base64EncodeWebSafe(evId).slice(0, 200);
  const hit = cache.get(ck);
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  const agg = {}; // modelId -> { name, plan, free, paid, by: { nick: { plan, free, paid, plans: {} } } }
  const get = function(mid, name){ if (!agg[mid]) agg[mid] = { name: name || mid, plan: 0, free: 0, paid: 0, by: {} }; return agg[mid]; };
  const who = function(m, nick){ if (!m.by[nick]) m.by[nick] = { plan: 0, free: 0, paid: 0, plans: {} }; return m.by[nick]; };
  const safeId = String(evId).replace(/[\\\/\?\*\[\]:]/g, '_').slice(0, 80);
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('投票_' + safeId);
  if (sh && sh.getLastRow() > 2) {
    sh.getRange(3, 1, sh.getLastRow() - 2, 12).getValues().forEach(function(r){
      const nick = String(r[4] || '').trim(), mid = String(r[8] || '').trim(), c = Number(r[10]) || 0, plan = String(r[5] || '').trim();
      if (!nick || !mid || !c) return;
      const m = get(mid, String(r[9] || '')), w = who(m, nick);
      m.plan += c; w.plan += c; if (plan) w.plans[plan] = 1;
    });
  }
  paidRows_(evId).forEach(function(p){
    const m = get(p.modelId, p.name), w = who(m, p.nick);
    m[p.kind] += p.votes; w[p.kind] += p.votes;
  });
  try { cache.put(ck, JSON.stringify(agg), 30); } catch (e) {}
  return agg;
}
// 演者ページを初めて開いたときの注意事項への「承認」を記録する（シート「演者承認記録」。2026-11-24）
const SHEET_TALENT_AGREE = '演者承認記録';
function talentAgree(data) {
  const t = talentByKey_(data.k);
  if (!t) return { ok: false, error: 'bad_link' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_TALENT_AGREE);
  if (!sh) { sh = ss.insertSheet(SHEET_TALENT_AGREE); sh.appendRow(['日時', 'モデルID', 'モデル名', '鍵の末尾', '端末']); sh.setFrozenRows(1); }
  sh.appendRow([new Date(), t.modelId, t.name, t.key.slice(-6), String(data.ua || '').slice(0, 300)]);
  return { ok: true };
}
// ════════════════════════════════════════
// 誰でも見られるランキング（ログイン不要。2026-12-06）
//  ・モデルごとの順位と合計票数（プラン票＋投票券の票）だけを返す。投票者の名前・票の内訳は返さない
//  ・対象は開催中のイベント。開催中がなければ、直近に終わったイベント（次のイベントが始まるまで最終結果を出す）
//  ・集計は演者ページと同じ talentAgg_（30秒キャッシュ）を使う
// ════════════════════════════════════════
function publicRanking(data) {
  const now = Date.now();
  const evs = (getEvents().events || []).map(function(e){
    return { id: String(e.id), name: String(e.name || ''), start: evTime_(e.startDate, e.startTime), end: evTime_(e.endDate, e.endTime) };
  }).filter(function(e){ return e.id && e.start && e.start <= now; }).sort(function(a, b){ return b.start - a.start; });
  const cur = evs.filter(function(e){ return now >= e.start && now <= e.end; })[0];
  const ev = cur || evs[0];
  if (!ev) return { ok: true, event: null, ranking: [], at: now };
  const agg = talentAgg_(ev.id);
  const models = talentModels_();
  const names = {}; models.forEach(function(m){ names[m.id] = m.name; });
  const ids = {}; models.forEach(function(m){ if (!m.hidden) ids[m.id] = 1; }); Object.keys(agg).forEach(function(id){ ids[id] = 1; });
  const ranking = Object.keys(ids).map(function(id){
    const a = agg[id] || { plan: 0, free: 0, paid: 0 };
    return { modelId: id, name: names[id] || (agg[id] && agg[id].name) || id, total: a.plan + a.free + a.paid };
  }).sort(function(a, b){ return b.total - a.total || (a.name < b.name ? -1 : 1); });
  var rk = 0, prev = null, sum = 0;
  ranking.forEach(function(x, i){ if (x.total !== prev) { rk = i + 1; prev = x.total; } x.rank = rk; sum += x.total; });
  return { ok: true, event: { id: ev.id, name: ev.name, start: ev.start, end: ev.end }, ranking: ranking, total: sum, at: now };
}
function talentView(data) {
  // 管理者は、専用リンクの鍵なしで、どのモデルのページも見られる（モデルIDと adminToken を渡す。2026-11-25）
  var t = null, admin = false;
  if (data.modelId) {
    if (!isLegacy_() && !isAdmin_(data)) return { ok: false, error: 'admin_required' };
    const mm = talentModels_().filter(function(x){ return x.id === String(data.modelId); })[0];
    if (!mm) return { ok: false, error: 'no_model' };
    t = { modelId: mm.id, name: mm.name }; admin = true;
  } else {
    t = talentByKey_(data.k);
  }
  if (!t) return { ok: false, error: 'bad_link' };
  const now = Date.now();
  const evs = (getEvents().events || []).map(function(e){
    return { id: String(e.id), name: String(e.name || ''), start: evTime_(e.startDate, e.startTime), end: evTime_(e.endDate, e.endTime) };
  }).filter(function(e){ return e.id && e.start && e.start <= now; }).sort(function(a, b){ return b.start - a.start; });
  // 演者が見られるのは、開催中のイベント。開催中のイベントがなければ、直近に終わったイベント（終了後も最終結果と投票者一覧を見られる。2026-11-30）
  //  管理者は、過去のイベントも選んで見られる（指定がなければ開催中、なければ直近のイベント）
  const cur = evs.filter(function(e){ return now >= e.start && now <= e.end; })[0];
  const ev = admin ? (evs.filter(function(e){ return e.id === String(data.evId || ''); })[0] || cur || evs[0]) : (cur || evs[0]);
  if (!ev) return { ok: true, admin: admin, model: { id: t.modelId, name: t.name }, events: [], event: null, at: now };
  const agg = talentAgg_(ev.id);
  const models = talentModels_();
  const names = {}; models.forEach(function(m){ names[m.id] = m.name; });
  // 全体のランキング（表示中のモデル全員＋票のあるモデル）
  const ids = {}; models.forEach(function(m){ if (!m.hidden) ids[m.id] = 1; }); Object.keys(agg).forEach(function(id){ ids[id] = 1; }); ids[t.modelId] = 1;
  const ranking = Object.keys(ids).map(function(id){
    const a = agg[id] || { plan: 0, free: 0, paid: 0 };
    return { modelId: id, name: names[id] || (agg[id] && agg[id].name) || id, total: a.plan + a.free + a.paid, me: id === t.modelId };
  }).sort(function(a, b){ return b.total - a.total || (a.name < b.name ? -1 : 1); });
  var rk = 0, prev = null;
  ranking.forEach(function(x, i){ if (x.total !== prev) { rk = i + 1; prev = x.total; } x.rank = rk; });
  // 自分の投票者一覧
  const mine = agg[t.modelId] || { plan: 0, free: 0, paid: 0, by: {} };
  const memSet = memberNickSet_();
  const voters = Object.keys(mine.by).map(function(n){
    const w = mine.by[n];
    // 演者ページでは、会員以外（投票券だけを買った人）もニックネームを表示する（応援ランキングは「ゲスト」のまま。2026-11-24）
    return { nick: n, guest: false, nonMember: !memSet[n], plans: Object.keys(w.plans), plan: w.plan, free: w.free, paid: w.paid, total: w.plan + w.free + w.paid };
  }).filter(function(x){ return x.total > 0; }).sort(function(a, b){ return b.total - a.total; });
  rk = 0; prev = null;
  voters.forEach(function(x, i){ if (x.total !== prev) { rk = i + 1; prev = x.total; } x.rank = rk; });
  return { ok: true, admin: admin, model: { id: t.modelId, name: names[t.modelId] || t.name },
           events: evs.map(function(e){ return { id: e.id, name: e.name, start: e.start, end: e.end }; }),
           event: ev, ranking: ranking, voters: voters,
           totals: { plan: mine.plan, free: mine.free, paid: mine.paid, total: mine.plan + mine.free + mine.paid }, at: now };
}
