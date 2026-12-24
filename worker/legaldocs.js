/**
 * Paralegal app: the paperwork itself (PDF). Used by worker/legal.js.
 *
 * Wording of the Notice to Owner, Claim of Lien and Notice of Commencement follows the forms in Florida Statutes
 * 713.06(2)(c), 713.08(3) and 713.13(1)(d). Don't shorten the warnings: the law requires them.
 * Recorded documents keep the 3" x 3" box at the top right of page one empty for the clerk.
 */
import * as PDFLibNS from "../crm/vendor/pdf-lib.min.js";
const PDFLib = PDFLibNS.PDFDocument ? PDFLibNS : PDFLibNS.default || globalThis.PDFLib;

export const usd = (n) => "$" + (Math.round((Number(n) || 0) * 100) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const longDate = (s) => (/^\d{4}-\d{2}-\d{2}/.test(String(s || "")) ? new Date(String(s).slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" }) : "");
const BL = "______________________________";

async function maker({ draft, title, recorded, prepared, base = 11 }) {
  const doc = await PDFLib.PDFDocument.create();
  const font = await doc.embedFont(PDFLib.StandardFonts.TimesRoman), bold = await doc.embedFont(PDFLib.StandardFonts.TimesRomanBold), sans = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
  const W = 612, H = 792, M = 64, ink = PDFLib.rgb(0, 0, 0), grey = PDFLib.rgb(0.4, 0.4, 0.4);
  const safe = (s) => String(s ?? "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/[•·]/g, "-").replace(/\t/g, " ").replace(/[^\x20-\x7E\xA0-\xFF\n]/g, "");
  let page, y;
  const add = () => {
    page = doc.addPage([W, H]); y = H - M;
    if (draft) page.drawText("DRAFT - NOT APPROVED", { x: 95, y: 200, size: 44, font: sans, color: PDFLib.rgb(0.75, 0.2, 0.15), opacity: 0.16, rotate: PDFLib.degrees(50) });
  };
  add();
  const need = (h) => { if (y - h < M) add(); };
  const wrap = (s, f, size, width) => {
    const out = [];
    for (const para of safe(s).split("\n")) {
      let cur = "";
      for (let w of para.split(/ +/)) {
        while (f.widthOfTextAtSize(w, size) > width) { let k = w.length; while (k > 1 && f.widthOfTextAtSize(w.slice(0, k), size) > width) k--; if (cur) { out.push(cur); cur = ""; } out.push(w.slice(0, k)); w = w.slice(k); }
        const t = cur ? cur + " " + w : w;
        if (f.widthOfTextAtSize(t, size) > width && cur) { out.push(cur); cur = w; } else cur = t;
      }
      out.push(cur);
    }
    return out;
  };
  const P = (s, { size = base, b = false, gap = 8, indent = 0, center = false, width } = {}) => {
    const f = b ? bold : font, lh = size * 1.27;
    for (const l of wrap(s, f, size, (width || W - 2 * M) - indent)) {
      need(lh); y -= lh;
      page.drawText(l, { x: center ? (W - f.widthOfTextAtSize(l, size)) / 2 : M + indent, y, size, font: f, color: ink });
    }
    y -= gap;
  };
  const H1 = (s) => { y -= 4; P(s, { size: 15, b: true, center: true, gap: 10 }); };
  const line = (label, w = 260, x = M) => { need(40); y -= 25; page.drawLine({ start: { x, y }, end: { x: x + w, y }, thickness: 0.8, color: ink }); y -= 11; page.drawText(safe(label), { x, y, size: 9, font, color: ink }); y -= 6; };
  const keep = (h) => need(h);
  if (recorded) { // left: who prepared it; right: 3 x 3 inches kept clear for the clerk
    const top = y;
    P(`Prepared by and return to:\n${prepared}`, { size: 9.5, width: 230, gap: 0 });
    y = Math.min(y, top - 216 + (M - 0)); // the clerk's box runs 3" down from the top edge of the sheet
    y -= 10;
  }
  return { doc, P, H1, line, keep, gap: (n) => { y -= n; }, font,
    async save() {
      const pages = doc.getPages();
      pages.forEach((p, i) => p.drawText(safe(`${title}   -   Page ${i + 1} of ${pages.length}`), { x: M, y: 34, size: 8, font, color: grey }));
      doc.setTitle(title); doc.setAuthor("Septic Specialists LLC");
      return doc.save();
    } };
}

const notaryOath = (k, st) => {
  k.P(`STATE OF FLORIDA\nCOUNTY OF ${BL}`, { gap: 6 });
  k.P(`Sworn to (or affirmed) and subscribed before me by means of [  ] physical presence or [  ] online notarization, this ______ day of ____________________, 20____, by ${st || BL}.`, { gap: 0 });
  k.line("(Signature of Notary Public - State of Florida)");
  k.line("(Print, Type, or Stamp Commissioned Name of Notary Public)");
  k.P("Personally Known ________ OR Produced Identification ________", { gap: 2 });
  k.P("Type of Identification Produced ______________________________");
};

/* d = the frozen facts of the document (see factsFor in legal.js) */
export async function renderDoc(type, d, { draft } = {}) {
  const f = { noc: noc, nto: nto, demand: demand, lien: lien, release: release, court: court }[type];
  return f(d, draft);
}

async function noc(d, draft) {
  const k = await maker({ draft, title: `Notice of Commencement - Job ${d.job_no}`, recorded: true, prepared: `${d.lienor}\n${d.lienor_address}` });
  k.P(`Permit No. ${d.permit_no || BL}          Tax Folio No. ${d.parcel_id || BL}`);
  k.H1("NOTICE OF COMMENCEMENT");
  k.P(`State of Florida\nCounty of ${d.county}`);
  k.P("The undersigned hereby gives notice that improvement will be made to certain real property, and in accordance with Chapter 713, Florida Statutes, the following information is provided in this Notice of Commencement.");
  const I = (s) => k.P(s, { gap: 5 }), S = (s) => k.P(s, { indent: 18, gap: 4 });
  I(`1. Description of property (legal description of the property, and street address if available): ${d.legal}\nStreet address: ${d.site_address}`);
  I(`2. General description of improvement: ${d.work}`);
  I("3. Owner information or Lessee information if the Lessee contracted for the improvement:");
  S(`a. Name and address: ${d.owner}, ${d.owner_address}`); S(`b. Interest in property: ${d.owner_interest || "Fee simple"}`); S("c. Name and address of fee simple titleholder (if different from Owner listed above): " + (d.titleholder || "Same"));
  I(`4. a. Contractor (name and address): ${d.contractor}, ${d.contractor_address}`); S(`b. Contractor's phone number: ${d.contractor_phone}`);
  I("5. Surety (if applicable, a copy of the payment bond is attached):");
  S(`a. Name and address: ${d.surety || "N/A"}`); S(`b. Phone number: ${d.surety ? BL : "N/A"}`); S(`c. Amount of bond: ${d.surety ? "$" + BL : "N/A"}`);
  I(`6. a. Lender (name and address): ${d.lender || "N/A"}`); S(`b. Lender's phone number: ${d.lender ? BL : "N/A"}`);
  I("7. Persons within the State of Florida designated by Owner upon whom notices or other documents may be served as provided by Section 713.13(1)(a)7., Florida Statutes:");
  S(`a. Name and address: ${d.noc_agent || "N/A"}`); S(`b. Phone numbers of designated persons: ${d.noc_agent ? BL : "N/A"}`);
  I(`8. a. In addition to himself or herself, Owner designates ${d.noc_copy || "N/A"} to receive a copy of the Lienor's Notice as provided in Section 713.13(1)(b), Florida Statutes.`); S(`b. Phone number of person or entity designated by owner: ${d.noc_copy ? BL : "N/A"}`);
  I(`9. Expiration date of notice of commencement (the expiration date will be 1 year after the date of recording unless a different date is specified): ${BL}`);
  k.P("WARNING TO OWNER: ANY PAYMENTS MADE BY THE OWNER AFTER THE EXPIRATION OF THE NOTICE OF COMMENCEMENT ARE CONSIDERED IMPROPER PAYMENTS UNDER CHAPTER 713, PART I, SECTION 713.13, FLORIDA STATUTES, AND CAN RESULT IN YOUR PAYING TWICE FOR IMPROVEMENTS TO YOUR PROPERTY. A NOTICE OF COMMENCEMENT MUST BE RECORDED AND POSTED ON THE SITE OF THE IMPROVEMENT BEFORE THE FIRST INSPECTION. IF YOU INTEND TO OBTAIN FINANCING, CONSULT WITH YOUR LENDER OR AN ATTORNEY BEFORE COMMENCING WORK OR RECORDING YOUR NOTICE OF COMMENCEMENT.", { b: true });
  k.P("Under penalty of perjury, I declare that I have read the foregoing notice of commencement and that the facts stated therein are true to the best of my knowledge and belief.", { gap: 0 });
  k.line("(Signature of Owner or Lessee, or Owner's or Lessee's Authorized Officer/Director/Partner/Manager)", 380);
  k.line("(Signatory's Title/Office)");
  k.keep(190);
  k.P(`STATE OF FLORIDA\nCOUNTY OF ${BL}`, { gap: 6 });
  k.P(`The foregoing instrument was acknowledged before me by means of [  ] physical presence or [  ] online notarization, this ______ day of ____________________, 20____, by ${BL} (name of person) as ____________________ (type of authority, e.g. officer, trustee, attorney in fact) for ${BL} (name of party on behalf of whom instrument was executed).`, { gap: 0 });
  k.line("(Signature of Notary Public - State of Florida)");
  k.line("(Print, Type, or Stamp Commissioned Name of Notary Public)");
  k.P("Personally Known ________ OR Produced Identification ________", { gap: 2 });
  k.P("Type of Identification Produced ______________________________");
  return k.save();
}

async function nto(d, draft) {
  const k = await maker({ draft, title: `Notice to Owner - Job ${d.job_no}`, base: 10 });
  k.P("WARNING! FLORIDA'S CONSTRUCTION LIEN LAW ALLOWS SOME UNPAID CONTRACTORS, SUBCONTRACTORS, AND MATERIAL SUPPLIERS TO FILE LIENS AGAINST YOUR PROPERTY EVEN IF YOU HAVE MADE PAYMENT IN FULL.", { b: true });
  k.P("UNDER FLORIDA LAW, YOUR FAILURE TO MAKE SURE THAT WE ARE PAID MAY RESULT IN A LIEN AGAINST YOUR PROPERTY AND YOUR PAYING TWICE.", { b: true });
  k.P("TO AVOID A LIEN AND PAYING TWICE, YOU MUST OBTAIN A WRITTEN RELEASE FROM US EVERY TIME YOU PAY YOUR CONTRACTOR.", { b: true });
  k.H1("NOTICE TO OWNER");
  k.P(`Date: ${longDate(d.date)}`);
  k.P(`To: ${d.owner}\n${d.owner_address}`);
  k.P("The undersigned hereby informs you that he or she has furnished or is furnishing services or materials as follows:", { gap: 4 });
  k.P(d.work, { indent: 18 });
  k.P(`for the improvement of the real property identified as ${d.site_address}${d.legal ? `; ${d.legal}` : ""}${d.parcel_id ? `; Parcel ID ${d.parcel_id}` : ""}; ${d.county} County, Florida, under an order given by ${d.ordered_by}.`);
  k.P("Florida law prescribes the serving of this notice and restricts your right to make payments under your contract in accordance with Section 713.06, Florida Statutes.");
  k.P("IMPORTANT INFORMATION FOR YOUR PROTECTION", { b: true, center: true });
  k.P("Under Florida's laws, those who work on your property or provide materials and are not paid have a right to enforce their claim for payment against your property. This claim is known as a construction lien.");
  k.P("If your contractor fails to pay subcontractors or material suppliers or neglects to make other legally required payments, the people who are owed money may look to your property for payment, EVEN IF YOU HAVE PAID YOUR CONTRACTOR IN FULL.");
  k.P("PROTECT YOURSELF:", { b: true, gap: 4 });
  k.P("- RECOGNIZE that this Notice to Owner may result in a lien against your property unless all those supplying a Notice to Owner have been paid.", { indent: 12, gap: 4 });
  k.P("- LEARN more about the Construction Lien Law, Chapter 713, Part I, Florida Statutes, and the meaning of this notice by contacting an attorney or the Florida Department of Business and Professional Regulation.", { indent: 12, gap: 0 });
  k.line(`(Lienor's Signature)${d.signer ? "  " + d.signer + (d.signer_title ? ", " + d.signer_title : "") : ""}`, 300);
  k.P(`${d.lienor}\n${d.lienor_address}\n${d.lienor_phone}`);
  k.keep(60);
  k.P(`Copies to:\n${d.copies && d.copies.length ? d.copies.join("\n") : "None"}`, { size: 10 });
  return k.save();
}

async function demand(d, draft) {
  const k = await maker({ draft, title: `Final demand - Invoice ${d.job_no}` });
  k.P(`${d.lienor}\n${d.lienor_address}\n${d.lienor_phone}`, { gap: 16 });
  k.P(longDate(d.date), { gap: 16 });
  k.P(`${d.debtor}\n${d.debtor_address}`, { gap: 16 });
  k.P(`Re: Final demand for payment, Invoice #${d.job_no}, ${d.site_address}`, { b: true });
  k.P(`Dear ${d.debtor}:`);
  k.P(`Your account for the work we completed at ${d.site_address} is past due. The invoice total is ${usd(d.total)}, we have received ${usd(d.paid)}, and ${usd(d.balance)} remains unpaid${d.invoice_date ? ` from our invoice dated ${longDate(d.invoice_date)}` : ""}.`);
  k.P(`Please pay ${usd(d.balance)} by ${longDate(d.pay_by)}.`, { b: true });
  k.P(`If we do not receive payment by that date, we may use the remedies Florida law gives us, which may include ${d.can_lien ? "recording a construction lien against the property and " : ""}filing a claim in court for the unpaid balance and court costs.`);
  k.P(`If you dispute any part of this balance, or need to arrange payments, call us at ${d.lienor_phone} or write to ${d.lienor_email} before that date and tell us why. If you have already paid, please send us the date and payment method so we can correct our records.`);
  k.P("Sincerely,", { gap: 0 });
  k.line(`${d.signer || ""}${d.signer_title ? ", " + d.signer_title : ""}`.replace(/^, /, "") || "Authorized signature");
  k.P(d.lienor);
  return k.save();
}

async function lien(d, draft) {
  const k = await maker({ draft, title: `Claim of Lien - Job ${d.job_no}`, recorded: true, base: 10, prepared: `${d.lienor}\n${d.lienor_address}` });
  k.P("WARNING!", { b: true, center: true, gap: 4 });
  k.P("THIS LEGAL DOCUMENT REFLECTS THAT A CONSTRUCTION LIEN HAS BEEN PLACED ON THE REAL PROPERTY LISTED HEREIN. UNLESS THE OWNER OF SUCH PROPERTY TAKES ACTION TO SHORTEN THE TIME PERIOD, THIS LIEN MAY REMAIN VALID FOR ONE YEAR FROM THE DATE OF RECORDING, AND SHALL EXPIRE AND BECOME NULL AND VOID THEREAFTER UNLESS LEGAL PROCEEDINGS HAVE BEEN COMMENCED TO FORECLOSE OR TO DISCHARGE THIS LIEN.", { b: true });
  k.H1("CLAIM OF LIEN");
  k.P(`State of Florida\nCounty of ${d.county}`);
  let s = `Before me, the undersigned notary public, personally appeared ${d.signer || BL}, who was duly sworn and says that she or he is the agent of the lienor herein, ${d.lienor}, whose address is ${d.lienor_address}; and that in accordance with a contract with ${d.ordered_by}, lienor furnished labor, services, or materials consisting of ${d.work} on the following described real property in ${d.county} County, Florida:`;
  k.P(s);
  k.P(`${d.legal}${d.parcel_id ? `\nParcel ID: ${d.parcel_id}` : ""}\nStreet address: ${d.site_address}`, { indent: 24 });
  s = `owned by ${d.owner} of a total value of ${usd(d.total)}, of which there remains unpaid ${usd(d.balance)}, and furnished the first of the items on ${longDate(d.first_day)}, and the last of the items on ${longDate(d.last_day)}`;
  if (d.hired_by !== "owner") {
    s += `; and that the lienor served her or his notice to owner on ${longDate(d.nto_date)}, by ${d.nto_how || BL}`;
    if (d.hired_by === "sub") s += `; and that the lienor served copies of the notice on the contractor, ${d.gc}, on ${longDate(d.nto_date)}, by ${d.nto_how || BL}`;
  }
  k.P(s + ".", { gap: 0 });
  k.keep(205); // the signature and the notary block stay on one page
  k.line(`(Signature)  ${d.signer || ""}${d.signer_title ? ", " + d.signer_title : ""}, agent of ${d.lienor}`.replace("  ,", " "), 320);
  notaryOath(k, d.signer);
  return k.save();
}

async function release(d, draft) {
  const k = await maker({ draft, title: `Release of Lien - Job ${d.job_no}`, recorded: true, prepared: `${d.lienor}\n${d.lienor_address}` });
  k.H1("SATISFACTION AND RELEASE OF CLAIM OF LIEN");
  k.P(`State of Florida\nCounty of ${d.county}`);
  k.P(`${d.lienor}, whose address is ${d.lienor_address}, is the lienor in the Claim of Lien recorded on ${longDate(d.lien_date)} as ${d.lien_ref || BL} in the Official Records of ${d.county} County, Florida, against the following described real property owned by ${d.owner}:`);
  k.P(`${d.legal}${d.parcel_id ? `\nParcel ID: ${d.parcel_id}` : ""}\nStreet address: ${d.site_address}`, { indent: 24 });
  k.P("The lienor acknowledges that the debt secured by the Claim of Lien has been satisfied, releases the property from the Claim of Lien, and directs the Clerk of the Circuit Court to discharge it of record.", { gap: 0 });
  k.keep(215);
  k.line(`(Signature)  ${d.signer || ""}${d.signer_title ? ", " + d.signer_title : ""}, for ${d.lienor}`.replace("  ,", " "), 320);
  notaryOath(k, d.signer);
  return k.save();
}

async function court(d, draft) {
  const small = d.balance <= 8000;
  const k = await maker({ draft, title: `${small ? "Statement of Claim" : "Case summary for attorney"} - Invoice ${d.job_no}` });
  if (small) {
    k.P(`IN THE COUNTY COURT, IN AND FOR ${d.county.toUpperCase()} COUNTY, FLORIDA\nSMALL CLAIMS DIVISION`, { b: true, center: true });
    k.P(`Case No. ${BL}`, { gap: 12 });
    k.P(`${d.lienor},\n     Plaintiff,\nvs.\n${d.debtor},\n     Defendant.`, { gap: 12 });
    k.H1("STATEMENT OF CLAIM");
    k.P(`1. This is an action for damages that do not exceed $8,000, exclusive of costs, interest, and attorney's fees.`);
    k.P(`2. At the Defendant's request, the Plaintiff furnished the following work at ${d.site_address}, ${d.county} County, Florida${d.first_day ? (d.last_day && d.last_day !== d.first_day ? `, between ${longDate(d.first_day)} and ${longDate(d.last_day)}` : `, on ${longDate(d.first_day)}`) : ""}: ${d.work}`);
    k.P(`3. The Plaintiff billed the Defendant ${usd(d.total)}${d.invoice_date ? ` on ${longDate(d.invoice_date)}` : ""} (Invoice #${d.job_no}). The Defendant has paid ${usd(d.paid)}. The balance of ${usd(d.balance)} is due and unpaid.`);
    if (d.demand_date) k.P(`4. The Plaintiff sent the Defendant a written demand for payment on ${longDate(d.demand_date)}. It has not been paid.`);
    k.P(`WHEREFORE, the Plaintiff demands judgment against the Defendant for ${usd(d.balance)}, plus court costs and any interest allowed by law.`, { gap: 0 });
    k.line(`${d.signer || "Authorized officer"}${d.signer_title ? ", " + d.signer_title : ""}, for the Plaintiff`, 300);
    k.P(`${d.lienor}\n${d.lienor_address}\n${d.lienor_phone}  -  ${d.lienor_email}`);
    k.P(`Defendant's address for service: ${d.debtor_address}`);
  } else {
    k.H1("CASE SUMMARY FOR ATTORNEY");
    k.P(`Creditor: ${d.lienor}, ${d.lienor_address}, ${d.lienor_phone}, ${d.lienor_email}`);
    k.P(`Customer: ${d.debtor}, ${d.debtor_address}`);
    k.P(`Property: ${d.site_address}, ${d.county} County. ${d.legal || ""}${d.parcel_id ? ` Parcel ID ${d.parcel_id}.` : ""}\nOwner of record: ${d.owner || "not looked up"}`);
    k.P(`Hired by: ${{ owner: "the property owner", builder: "a builder / general contractor", sub: "another subcontractor" }[d.hired_by] || "not set"}`);
    k.P(`Work: ${d.work}`);
    k.P(`First day on site: ${longDate(d.first_day) || "-"}\nLast day on site: ${longDate(d.last_day) || "-"}`);
    k.P(`Invoice #${d.job_no}${d.invoice_date ? `, ${longDate(d.invoice_date)}` : ""}: ${usd(d.total)}\nPaid: ${usd(d.paid)}\nBalance: ${usd(d.balance)}`, { b: true });
    k.P(`Paperwork so far:\n${(d.history || []).join("\n") || "None"}`);
  }
  if (small || d.payments?.length) k.P(`Payments received:\n${(d.payments || []).map((p) => `${longDate(p.date)}   ${usd(p.amount)}   ${p.method || ""}`).join("\n") || "None"}`, { size: 10 });
  k.P(`Attach: the signed estimate or contract, Invoice #${d.job_no}, photos of the finished work, and the demand letter with proof of mailing.`, { size: 10 });
  return k.save();
}
