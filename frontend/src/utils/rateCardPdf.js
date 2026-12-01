import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

const SECTION_THEMES = {
    OTE: [22, 101, 174],     // Economy Blue
    ECONOMY: [22, 101, 174],
    ARAMEX: [192, 0, 0],     // Aramex Red
    DGR: [242, 183, 5],      // DHL Gold
    DHL: [242, 183, 5],
    SMSA: [109, 40, 217],    // SMSA Violet
};

const getThemeColor = (carrierCode = '') => {
    const key = String(carrierCode).trim().toUpperCase();
    return SECTION_THEMES[key] || [30, 41, 59];
};

const isLightColor = ([r, g, b]) => (r * 299 + g * 587 + b * 114) / 1000 > 155;

export function exportRateCardPdf(card) {
    if (!card) return;
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const margin = 12;

    // Header banner
    doc.setFillColor(20, 52, 100);
    doc.rect(0, 0, pageWidth, 24, 'F');
    doc.setFillColor(192, 0, 0);
    doc.rect(0, 24, pageWidth * 0.5, 1.5, 'F');
    doc.setFillColor(242, 183, 5);
    doc.rect(pageWidth * 0.5, 24, pageWidth * 0.5, 1.5, 'F');

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.text('target', margin, 13);
    doc.setFontSize(7);
    doc.setFont('helvetica', 'normal');
    doc.text('logistics', margin + 2, 17);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.text('EXPORT RATE CARD', pageWidth - margin, 15, { align: 'right' });

    // Title row
    doc.setTextColor(30, 41, 59);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text('Rates by service', margin, 34);

    doc.setTextColor(192, 0, 0);
    doc.text(String(card.name || card.code || ''), margin + 35, 34);

    doc.setTextColor(100, 116, 139);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.text(`Weight in kg | All rates in ${card.currency || 'KWD'}`, pageWidth - margin, 34, { align: 'right' });

    const sections = Array.isArray(card.sections) ? card.sections : [];
    let currentY = 40;

    // Render sections in groups of up to 3 side-by-side (matching the PDF layout)
    for (let i = 0; i < sections.length; i += 3) {
        const chunk = sections.slice(i, i + 3);
        const gap = 5;
        const totalAvail = pageWidth - margin * 2 - gap * (chunk.length - 1);
        const colWeights = chunk.map((s) => Math.max(2, (s.columns?.length || 1) + 1));
        const totalWeight = colWeights.reduce((a, b) => a + b, 0);

        let xOffset = margin;
        let maxBottomY = currentY;

        chunk.forEach((sec, idx) => {
            const boxWidth = (totalAvail * colWeights[idx]) / totalWeight;
            const theme = getThemeColor(sec.carrierCode);
            const textColor = isLightColor(theme) ? [15, 23, 42] : [255, 255, 255];

            // Section title bar
            doc.setFillColor(...theme);
            doc.rect(xOffset, currentY, boxWidth, 7, 'F');
            doc.setTextColor(...textColor);
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(8.5);
            const headerLabel = sec.subtitle ? `${sec.title || sec.carrierCode} | ${sec.subtitle}` : (sec.title || sec.carrierCode);
            doc.text(headerLabel, xOffset + 2.5, currentY + 4.8, { maxWidth: boxWidth - 5 });

            const columns = Array.isArray(sec.columns) ? sec.columns : [];
            const headRow = [
                'Weight\nkg',
                ...columns.map((c) => (c.sublabel ? `${c.label}\n${c.sublabel}` : c.label)),
            ];
            const rows = (sec.rows || []).map((w) => {
                const wKey = String(w);
                const rowCells = sec.cells?.[wKey] || sec.cells?.[Number(w).toFixed(1)] || {};
                return [
                    Number(w).toFixed(1),
                    ...columns.map((c) => {
                        const val = rowCells[c.key];
                        return val !== undefined && val !== null && val !== '' ? Number(val).toFixed(3) : '—';
                    }),
                ];
            });

            autoTable(doc, {
                startY: currentY + 8,
                margin: { left: xOffset, right: pageWidth - (xOffset + boxWidth) },
                tableWidth: boxWidth,
                head: [headRow],
                body: rows,
                theme: 'grid',
                styles: {
                    fontSize: 7.5,
                    cellPadding: 1.4,
                    halign: 'center',
                    valign: 'middle',
                    lineColor: theme,
                    lineWidth: 0.2,
                },
                headStyles: {
                    fillColor: theme,
                    textColor,
                    fontStyle: 'bold',
                    fontSize: 7.5,
                },
                columnStyles: {
                    0: {
                        fontStyle: 'bold',
                        textColor: isLightColor(theme) ? [146, 64, 14] : theme,
                        fillColor: [248, 250, 252],
                    },
                },
            });

            const finalY = doc.lastAutoTable?.finalY || currentY + 20;
            if (finalY > maxBottomY) maxBottomY = finalY;
            xOffset += boxWidth + gap;
        });

        currentY = maxBottomY + 8;
        if (currentY > pageHeight - 45 && i + 3 < sections.length) {
            doc.addPage();
            currentY = 16;
        }
    }

    // Service / Applies to footer table
    if (sections.length > 0) {
        if (currentY > pageHeight - 45) {
            doc.addPage();
            currentY = 16;
        }
        autoTable(doc, {
            startY: currentY,
            margin: { left: margin, right: margin },
            head: [['Service', 'Applies to']],
            body: sections.map((sec) => [
                sec.title || sec.carrierCode,
                sec.appliesTo || `${sec.title || sec.carrierCode} shipping`,
            ]),
            theme: 'grid',
            styles: { fontSize: 8, cellPadding: 2, lineColor: [148, 163, 184], lineWidth: 0.2 },
            headStyles: { fillColor: [226, 232, 240], textColor: [15, 23, 42], fontStyle: 'bold' },
            columnStyles: { 0: { cellWidth: 50, fontStyle: 'bold', halign: 'center' } },
            didParseCell: (data) => {
                if (data.section === 'body' && data.column.index === 0) {
                    const sec = sections[data.row.index];
                    if (sec) {
                        const theme = getThemeColor(sec.carrierCode);
                        data.cell.styles.fillColor = theme;
                        data.cell.styles.textColor = isLightColor(theme) ? [15, 23, 42] : [255, 255, 255];
                    }
                }
            },
        });
    }

    // Footer bar
    doc.setDrawColor(203, 213, 225);
    doc.line(margin, pageHeight - 14, pageWidth - margin, pageHeight - 14);
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text('Target Logistics', margin, pageHeight - 9);
    doc.text(
        'Kuwait - Qibla - 9th Commercial Area | Souq Al-Safat - 2nd Floor - Office 5 | Tel: +965 69095959',
        pageWidth - margin,
        pageHeight - 9,
        { align: 'right' }
    );

    const safeName = String(card.code || card.name || 'rate-card').replace(/[^a-zA-Z0-9_-]+/g, '_');
    doc.save(`${safeName}.pdf`);
}
