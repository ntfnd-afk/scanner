/**
 * Google Apps Script web app to receive scanner events and write to a Google Sheet.
 * Deploy: Publish -> Deploy as web app -> Execute as: Me, Access: Anyone with link (or your domain)
 * URL from deployment = SYNC_URL in the PWA.
 */
function doPost(e) {
  try {
    var body = e.postData && e.postData.contents ? e.postData.contents : null;
    if (!body) return ContentService.createTextOutput(JSON.stringify({ok:false,error:'empty'})).setMimeType(ContentService.MimeType.JSON);
    var data = JSON.parse(body);
    var events = data.events || [];
    var ss = SpreadsheetApp.openById('PUT_YOUR_SHEET_ID_HERE'); // <- change this
    var sh = ss.getSheetByName('raw_log') || ss.insertSheet('raw_log');
    if (sh.getLastRow() === 0) {
      sh.appendRow(['uuid','ts','type','operator','client','box','code','syncedAt','source']);
    }
    var rows = [];
    var ts = new Date();
    for (var i=0;i<events.length;i++){
      var r = events[i];
      rows.push([r.uuid, r.ts, r.type, r.operator, r.client, r.box, r.code, new Date(), 'pwa']);
    }
    if (rows.length) sh.getRange(sh.getLastRow()+1,1,rows.length,rows[0].length).setValues(rows);
    return ContentService.createTextOutput(JSON.stringify({ok:true,count:rows.length})).setMimeType(ContentService.MimeType.JSON);
  } catch(err){
    return ContentService.createTextOutput(JSON.stringify({ok:false,error:String(err)})).setMimeType(ContentService.MimeType.JSON);
  }
}