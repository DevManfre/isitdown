// ServiceNow Scripted REST resource (POST) for IsItDown's webhook.
// Setup: docs/recipes/ticketing.md
//
// Verifies the signature, then keeps one ServiceNow incident per provider
// incident: opened creates it, updated adds a work note, resolved resolves it.
// ES5 on purpose: that is what a global-scope script runs as by default.
(function process(request, response) {
  var MAX_AGE_MS = 5 * 60 * 1000;

  function answer(status, text) {
    response.setStatus(status);
    response.setBody({ result: text });
  }

  // generateMac answers in Base64, the header is hexadecimal.
  function hexOf(base64) {
    var alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    var bits = 0;
    var held = 0;
    var hex = '';
    for (var i = 0; i < base64.length; i++) {
      var value = alphabet.indexOf(base64.charAt(i));
      if (value < 0) continue; // padding, line breaks
      held = (held << 6) | value;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        hex += ('0' + ((held >> bits) & 255).toString(16)).slice(-2);
        held = held & ((1 << bits) - 1);
      }
    }
    return hex;
  }

  function same(a, b) {
    var diff = a.length ^ b.length;
    for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
    return diff === 0;
  }

  // The exact text that was sent: a re-serialised body has another signature.
  var body = String(request.body.dataString);
  var timestamp = String(request.getHeader('X-IsItDown-Timestamp') || '');
  var signature = String(request.getHeader('X-IsItDown-Signature') || '');
  var secret = String(gs.getProperty('isitdown.webhook.secret') || '');
  var mac = new GlideCertificateEncryption().generateMac(
    GlideStringUtil.base64Encode(secret),
    'HmacSHA256',
    timestamp + '.' + body
  );
  var age = Math.abs(new Date().getTime() - Date.parse(timestamp));
  if (secret === '' || !(age <= MAX_AGE_MS) || !same('sha256=' + hexOf(String(mac)), signature)) {
    return answer(401, 'bad signature');
  }

  var event = JSON.parse(body);
  var change = event.change;
  if (event.schemaVersion !== 1) return answer(400, 'unknown schemaVersion');
  // Drills are pretend, and every other kind is not about one incident.
  if (change.drill || !change.incident) return answer(200, 'ignored');

  var key = 'isitdown/' + change.providerId + '/incident/' + change.incident.id;
  var ticket = new GlideRecord('incident');
  ticket.addQuery('correlation_id', key);
  ticket.addActiveQuery();
  ticket.query();
  var found = ticket.next();

  if (change.kind === 'incident_resolved') {
    if (!found) return answer(200, 'nothing open');
    ticket.state = 6; // Resolved
    ticket.close_code = 'Solution provided'; // one of your instance's own choices
    ticket.close_notes = event.message;
    ticket.update();
    return answer(200, 'resolved');
  }
  if (found) {
    ticket.work_notes = event.message;
    ticket.update();
    return answer(200, 'updated');
  }
  var level = { major_outage: 1, partial_outage: 2 }[change.currentStatus] || 3;
  ticket.initialize();
  ticket.correlation_id = key;
  ticket.short_description = event.service.name + ': ' + (change.incident.name || 'incident');
  ticket.description = event.message;
  ticket.impact = level;
  ticket.urgency = level;
  ticket.insert();
  return answer(201, 'created');
})(request, response);
