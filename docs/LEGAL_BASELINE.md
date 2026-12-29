# Sổ Sạch — LEGAL BASELINE (la verità che il prodotto implementa)
*Aggiornare questo file OGNI volta che cambia una costante fiscale nel codice o
una citazione nei materiali. La routine settimanale `weekly-sosach-legal-watch`
confronta le fonti ufficiali CONTRO questo file: se diverge, scatta l'allerta.*
*Ultimo aggiornamento: 2026-12-29 (righe 2, 3 e 4 corrette; righe 8-11 nuove). Fonti lette: volantino Thuế Quảng Ninh, chinhphu.vn, LuatVietnam, Thanh Niên. Da far confermare a un đại lý thuế.*
*Nota: L.109/2025 introduce categorie a 5% TNCN (contenuti digitali, affitti) che il prodotto NON modella — fuori segmento, da rivalutare se il segmento si allarga.*

## Regime e obblighi
| # | Assunzione del prodotto | Fonte normativa | Dove vive nel codice/materiali |
|---|---|---|---|
| 1 | Thuế khoán abolito dal 01/01/2026; hộ kinh doanh dichiara su libri veri | Nghị quyết 198/2025/QH15 + L. Quản lý thuế 108/2025/QH15 | copy sito, deck, brief |
| 2 | **Solo sopra 1 tỷ/anno**: dichiarazione trimestrale mẫu **01/CNKD**, scadenza ultimo giorno del mese successivo al trimestre, dal trimestre in cui il ricavo cumulato supera 1 tỷ | **Thông tư 50/2026/TT-BTC** (sostituisce 40/2021 dal 01/01/2026) | `src/tax.js` quarterlyTax (exempt), quarterDeadline; `src/declaration.js`; `src/assistant.js` (prompt). Il numero della circolare NON è più stampato: il modulo potrebbe essere passato a Thông tư 89/2026, da verificare |
| 3 | Soglia esenzione VAT/PIT: **1 tỷ VND/anno** (alzata da 500M). 1 tỷ esatto è esente; il superamento è strettamente maggiore | Nghị định 141/2026/NĐ-CP | `src/tax.js` THRESHOLDS.taxFree (env TAX_FREE_THRESHOLD) |
| 4 | Aliquote presuntive su ricavi: distribuzione 1%+0,5% · F&B/servizi-con-merce 3%+1,5% · servizi puri 5%+2% — valori INVARIATI. **La TNCN si calcola solo sulla parte del ricavo annuo oltre 1 tỷ**, la GTGT su tutto | Luật GTGT 48/2024/QH15 + Luật TNCN 109/2025/QH15, regime **NĐ 68/2026/NĐ-CP** (mod. 141/2026; ex Circ. 40/2021) | `src/tax.js` CATEGORIES |
| 5 | E-invoice da registratore (MTT) sopra 1 tỷ | **Nghị định 254/2026/NĐ-CP** (in vigore 01/07/2026; abroga 123/2020, 70/2025, art.1 41/2022) + Thông tư 91/2026/TT-BTC | soglia in `src/tax.js` eInvoice; citazioni in deck/brief/sito |
| 6 | 70/2025 e 123/2020 = SOLO storia, mai legge viva | — | materiali: sempre accoppiati a 254/2026 |
| 7 | Il README pubblico (vetrina GitHub / mirror so-sach-app) cita solo norme vive e la soglia 1 tỷ | tutte le righe sopra | `README.md` (radice repo) — superficie sorvegliata dalla routine settimanale |
| 8 | Fino a 1 tỷ/anno: nessuna tờ khai trimestrale; UNA comunicazione del ricavo annuo, mẫu **01/TKN-CNKD**, entro il **31/01** dell'anno dopo (2026: 31/01/2027). Chi apre nel primo semestre comunica anche entro il 31/7 | regime NĐ 68/2026 mod. 141/2026 | `src/tax.js` noticeDeadline, `src/declaration.js` kind "notice", prompt dell'assistente |
| 9 | Riduzione **30% della TNCN** per 2026 e 2027, ricavi fino a 10 tỷ | **NĐ 398/2026/NĐ-CP** | `src/tax.js` pitCut |
| 10 | Metodo a percentuale sui ricavi fino a 3 tỷ nel 2026, 10 tỷ dal 2027. Oltre, il prodotto non calcola e rimanda al đại lý thuế | Luật 33/2026/QH16 | `src/tax.js` quarterlyTax (known) |
| 11 | La riduzione del 20% dell'aliquota GTGT finisce il 31/12/2026. Il prodotto non la calcola, la segnala | — | `src/declaration.js` note |
| 12 | APERTO: chi supera 1 tỷ a fine anno senza aver dichiarato prima potrebbe dover riportare nel Q4 il ricavo di tutto l'anno. Il prodotto avvisa e non calcola | indicazione di un funzionario (Thanh Niên) | `src/declaration.js` note |

## Sorgenti da sorvegliare (in quest'ordine)
1. `xaydungchinhsach.chinhphu.vn` + `vanban.chinhphu.vn` (primarie)
2. `thuvienphapluat.vn` / `luatvietnam.vn` (secondarie veloci)
3. `gdt.gov.vn` (circolari, mẫu, avvisi 01/CNKD)
4. Canarini di settore: `meinvoice.vn/tin-tuc`, `misa.vn` news — si ri-ancorano
   in fretta (provato: avevano già 254/2026 mentre noi citavamo 70/2025)

## Cosa conta come "richiede modifica"
- Cambio ALIQUOTE o SOGLIE (righe 3–4) → toccare `src/tax.js` + validare con đại lý thuế
- Nuovo decreto/circolare che sostituisce una fonte in tabella → citazioni in materiali+sito+README
- Cambio del mẫu 01/CNKD o delle scadenze → `src/declaration.js` + print sheet
- Cambi al regime hộ kinh doanh (definizioni, obblighi libri) → copy + spec prodotto
