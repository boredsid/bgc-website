# Partial seat cancellation — Apps Script email fallback snippet

> **Note:** When `EMAIL_PROVIDER=resend` is active, the Worker renders and sends `booking_seats_cancelled` directly via `renderBookingSeatsCancelledEmail` in `worker/src/email-templates.ts`. Only add this snippet to Google Apps Script (`Code.gs`) if you still rely on Apps Script as the primary sender or fallback.

## Payload sent by the Worker

```json
{
  "type": "booking_seats_cancelled",
  "to": "guest@example.com",
  "name": "Priya",
  "event": {
    "name": "Saturday Board Game Night",
    "date": "2026-12-26T16:00:00+05:30",
    "end_date": null,
    "is_all_day": false,
    "venue_name": "BGC Clubhouse",
    "venue_area": "Indiranagar"
  },
  "seats_cancelled": 2,
  "seats_remaining": 1,
  "refund_mode": "credit",
  "credit_amount_inr": 1000,
  "cash_refund_paise": 0,
  "razorpay_refund_id": null,
  "refund_speed": null,
  "refund_method": null,
  "reason": "Two friends couldn't make it"
}
```

## Handler branch for `doPost(e)` in `Code.gs`

Add this branch alongside `event_registration` / `event_waitlist` in `Code.gs`, then redeploy a new version under **Deploy → Manage deployments**:

```javascript
if (data.type === 'booking_seats_cancelled') {
  var when = formatEventWhen(data.event);
  var cancelledLabel = data.seats_cancelled === 1 ? '1 seat' : data.seats_cancelled + ' seats';
  var remainingLabel = data.seats_remaining === 1 ? '1 seat' : data.seats_remaining + ' seats';
  var venue = data.event.venue_name + (data.event.venue_area ? ', ' + data.event.venue_area : '');

  var refundLine = '';
  if (data.refund_mode === 'credit' && data.credit_amount_inr > 0) {
    refundLine = '<p><strong>₹' + data.credit_amount_inr + ' added to your BGC Store Credit</strong> (automatically applies to your next booking).</p>';
  } else if (data.refund_mode === 'razorpay_refund' && data.cash_refund_paise > 0) {
    var rzpAmt = '₹' + (data.cash_refund_paise / 100).toFixed(data.cash_refund_paise % 100 === 0 ? 0 : 2);
    refundLine = '<p><strong>' + rzpAmt + ' refund initiated via Razorpay</strong>' +
      (data.razorpay_refund_id ? ' (Refund ID: ' + data.razorpay_refund_id + ')' : '') + '.</p>';
    if (data.credit_amount_inr > 0) {
      refundLine += '<p>Plus <strong>₹' + data.credit_amount_inr + '</strong> returned to your BGC Store Credit.</p>';
    }
  } else if (data.refund_mode === 'manual_refund' && data.cash_refund_paise > 0) {
    var manAmt = '₹' + (data.cash_refund_paise / 100).toFixed(data.cash_refund_paise % 100 === 0 ? 0 : 2);
    refundLine = '<p><strong>' + manAmt + ' refund processed</strong>' +
      (data.refund_method ? ' via ' + data.refund_method.toUpperCase() : '') + '.</p>';
    if (data.credit_amount_inr > 0) {
      refundLine += '<p>Plus <strong>₹' + data.credit_amount_inr + '</strong> returned to your BGC Store Credit.</p>';
    }
  }

  var html = '<div style="font-family:Verdana,sans-serif;max-width:600px;margin:0 auto;color:#1A1A1A;">' +
    '<h2>Booking updated, ' + data.name + '</h2>' +
    '<p>' + cancelledLabel + ' cancelled for <strong>' + data.event.name + '</strong>. You still have <strong>' + remainingLabel + ' confirmed</strong>.</p>' +
    '<p>' + when.dateStr + ' · ' + when.timeStr + '<br>' + venue + '</p>' +
    refundLine +
    (data.reason ? '<p style="color:#666;">Note: ' + data.reason + '</p>' : '') +
    '</div>';

  MailApp.sendEmail({
    to: data.to,
    subject: '[BGC] Booking updated — ' + data.event.name + ' (' + remainingLabel + ' confirmed)',
    htmlBody: html,
  });
  return ContentService.createTextOutput(JSON.stringify({ success: true }))
    .setMimeType(ContentService.MimeType.JSON);
}
```
