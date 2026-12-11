import React from 'react';
import WhatsAppLogsDashboard from '../components/whatsapp/logs/WhatsAppLogsDashboard';

/** Format human-readable message text matching exact Meta template copy */
export function formatExactMessageCopy(log) {
    if (!log) return '';
    const payload = log.payloadJson || {};
    const recordedContent = payload.content || log.responseJson?.message?.content;
    if (typeof recordedContent === 'string' && recordedContent.trim()) return recordedContent;
    const firstRow = payload.rows?.[0] || {};
    const vars = firstRow.variables || payload.variables || payload.template_params?.parameters || [];
    const headerVars = firstRow.headerVariables || payload.headerVariables ||
        Object.values(payload.template_params?.processed_params?.header || {});
    const shipmentAwb = headerVars[0] || log.trackingNumber || log.shipment?.dhlTrackingNumber || log.shipment?.carrierShipmentId || '';
    const tmpl = String(log.templateName || payload.templateName || 'shipment_confirmation_2').toLowerCase();

    if (tmpl === 'shipment_confirmation_2') {
        const [invoice = '', date = '', recvName = '', recvTel = '', trackUrl = ''] = vars;
        const effDate = date || (log.sentAt ? new Date(log.sentAt).toISOString().slice(0, 10) : '');
        const effTel = recvTel || log.recipientPhone || '';
        const docs = log.shipment?.documents || {};
        const effInvoice = invoice || (docs.phenixReceiptNo ? `Bill #${docs.phenixBillId} (Receipt #${docs.phenixReceiptNo})` : (docs.phenixBillId ? `Bill #${docs.phenixBillId}` : (docs.invoiceNumber || shipmentAwb || '')));
        const effUrl = trackUrl || (shipmentAwb ? `https://target-kw.com/track/${shipmentAwb}` : '');

        return (
            (shipmentAwb ? `Shipment: ${shipmentAwb}\n\n` : '') +
            `Invoice: ${effInvoice}\n` +
            `Date: ${effDate}\n` +
            `Receiver Name: ${recvName || log.recipientName || 'Valued Customer'}\n` +
            `Receiver Tel: ${effTel}\n` +
            `Track Order: ${effUrl}`
        ).trim();
    }

    if (tmpl === 'shipment_tracking_quick') {
        const [headerAwb = '', date = '', , recvName = '', recvTel = '', trackUrl = ''] = vars;
        const effAwb = shipmentAwb || headerAwb;
        return (
            (effAwb ? `Shipment: ${effAwb}\n\n` : '') +
            `Track Order: ${trackUrl || `https://target-kw.com/track/${effAwb}`}\n` +
            `Date: ${date || ''}\n` +
            `Receiver: ${recvName || log.recipientName || 'Recipient'}\n` +
            `Phone: ${recvTel || log.recipientPhone || ''}`
        ).trim();
    }

    if (tmpl === 'new_shipment_created') {
        const [route = '', estDelivery = '', status = '', updated = '', trackUrl = ''] = vars;
        return (
            (shipmentAwb ? `Shipment: ${shipmentAwb}\n\n` : '') +
            `Route: ${route || 'Kuwait City, KW → Destination'}\n` +
            (estDelivery ? `Estimated Delivery: ${estDelivery}\n` : '') +
            `Status: ${status || 'Shipment In Transit'}\n` +
            (updated ? `Updated: ${updated}\n` : '') +
            `Track Order: ${trackUrl || `https://target-kw.com/track/${shipmentAwb}`}`
        ).trim();
    }

    if (tmpl === 'account_statement_v1') {
        const [contactName = '', orgName = '', balance = '', date = ''] = vars;
        return (
            `Account Statement\n\n` +
            `Contact: ${contactName || 'Valued Partner'}\n` +
            `Company: ${orgName || ''}\n` +
            `Current Outstanding: ${balance || '0.000 KWD'}\n` +
            `Date: ${date || new Date().toLocaleDateString('en-GB')}`
        ).trim();
    }

    if (tmpl === 'invoice_notification_v1') {
        const [contactName = '', invNum = '', total = '', dueDate = ''] = vars;
        return (
            `Invoice Notification\n\n` +
            `Client: ${contactName || 'Valued Client'}\n` +
            `Invoice #: ${invNum || ''}\n` +
            `Total Due: ${total || '0.000 KWD'}\n` +
            `Payment Due Date: ${dueDate || 'Upon receipt'}`
        ).trim();
    }

    const lines = [];
    if (shipmentAwb) lines.push(`Shipment: ${shipmentAwb}`);
    vars.forEach((v, idx) => {
        if (v) lines.push(`Field ${idx + 1}: ${v}`);
    });
    if (lines.length > 0) return lines.join('\n');
    return `Shipment Notification\nTracking: ${log.trackingNumber}\nRecipient: ${log.recipientPhone || 'On File'}`;
}

export const AdminWhatsAppLogsPage = () => {
    return <WhatsAppLogsDashboard variant="v1" />;
};

export default AdminWhatsAppLogsPage;
