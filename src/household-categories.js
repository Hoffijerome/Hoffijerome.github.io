const incomeKinds = new Set(["activeIncome", "passiveIncome", "pensionIncome"]);

export const SAVINGS_HORIZONS = [
  { id: "short", label: "Kurzfristig", section: "Sparen Kurzfristig", icon: "K", description: "Liquidität, Notgroschen und Ziele bis etwa drei Jahre" },
  { id: "medium", label: "Mittelfristig", section: "Sparen Mittelfristig", icon: "M", description: "Wertpapiere, Sachwerte, Bausparen und mittlere Ziele" },
  { id: "long", label: "Langfristig", section: "Sparen Langfristig", icon: "L", description: "Rente, Altersvorsorge und langfristiger Vermögensaufbau" }
];

export const HOUSEHOLD_STARTER_AREAS = [
  { id: "income-work", family: "income", label: "Arbeit & Beruf", icon: "€", templateId: "income-salary", templateIds: ["income-salary", "income-partner-salary", "income-side-job", "income-bonus", "income-self-employed", "income-business"] },
  { id: "income-family", family: "income", label: "Staat & Familie", icon: "+", templateId: "income-child-benefit", templateIds: ["income-child-benefit", "income-parental-benefit", "income-sick-benefit", "income-maintenance"] },
  { id: "income-capital", family: "income", label: "Kapital & Vermietung", icon: "↗", templateId: "income-rent", templateIds: ["income-rent", "income-interest", "income-dividends", "income-participation"] },
  { id: "income-pension", family: "income", label: "Rente & Pension", icon: "◷", templateId: "income-statutory-pension", templateIds: ["income-statutory-pension", "income-company-pension", "income-private-pension"] },
  { id: "expense-housing", family: "expense", label: "Wohnen", icon: "⌂", templateId: "expense-rent", templateIds: ["expense-rent", "expense-housing-costs", "expense-electricity", "expense-heating", "expense-water", "expense-property-tax", "expense-home-maintenance"] },
  { id: "expense-living", family: "expense", label: "Lebenshaltung", icon: "●", templateId: "expense-groceries", templateIds: ["expense-groceries", "expense-drugstore", "expense-clothing", "expense-furniture", "expense-pets"] },
  { id: "expense-mobility", family: "expense", label: "Mobilität", icon: "→", templateId: "expense-fuel", templateIds: ["expense-car-financing", "expense-fuel", "expense-car-tax", "expense-car-maintenance", "expense-public-transport", "expense-mobility-other"] },
  { id: "expense-insurance", family: "expense", label: "Versicherungen", icon: "✓", templateId: "expense-liability-insurance", templateIds: ["expense-health-insurance", "expense-liability-insurance", "expense-household-insurance", "expense-legal-insurance", "expense-disability-insurance", "expense-other-insurance", "expense-car-insurance"] },
  { id: "expense-family", family: "expense", label: "Familie & Bildung", icon: "♥", templateId: "expense-childcare", templateIds: ["expense-childcare", "expense-education", "expense-maintenance", "expense-children"] },
  { id: "expense-leisure", family: "expense", label: "Freizeit", icon: "★", templateId: "expense-leisure", templateIds: ["expense-restaurants", "expense-leisure", "expense-travel", "expense-gifts", "expense-subscriptions"] }
];

const savingsSectionMap = new Map(SAVINGS_HORIZONS.map((horizon) => [horizon.id, horizon.section]));

export const HOUSEHOLD_TEMPLATES = [
  { id: "income-salary", family: "income", category: "Arbeit & Beruf", label: "Gehalt / Lohn", kind: "activeIncome", section: "Aktive Einnahmen", group: "Arbeit & Beruf" },
  { id: "income-partner-salary", family: "income", category: "Arbeit & Beruf", label: "Gehalt Partner/in", kind: "activeIncome", section: "Aktive Einnahmen", group: "Arbeit & Beruf" },
  { id: "income-side-job", family: "income", category: "Arbeit & Beruf", label: "Nebenjob / Minijob", kind: "activeIncome", section: "Aktive Einnahmen", group: "Arbeit & Beruf" },
  { id: "income-bonus", family: "income", category: "Arbeit & Beruf", label: "Bonus / Provision", kind: "activeIncome", section: "Aktive Einnahmen", group: "Sonderzahlungen" },
  { id: "income-self-employed", family: "income", category: "Selbstständigkeit", label: "Selbstständige Einnahmen / Honorar", kind: "activeIncome", section: "Aktive Einnahmen", group: "Selbstständigkeit" },
  { id: "income-business", family: "income", category: "Selbstständigkeit", label: "Gewerbliche Einnahmen", kind: "activeIncome", section: "Aktive Einnahmen", group: "Selbstständigkeit" },
  { id: "income-child-benefit", family: "income", category: "Staat & Familie", label: "Kindergeld", kind: "passiveIncome", section: "Passive Einnahmen", group: "Staatliche Leistungen" },
  { id: "income-parental-benefit", family: "income", category: "Staat & Familie", label: "Elterngeld", kind: "passiveIncome", section: "Passive Einnahmen", group: "Staatliche Leistungen" },
  { id: "income-sick-benefit", family: "income", category: "Staat & Familie", label: "Kranken- / Arbeitslosengeld", kind: "passiveIncome", section: "Passive Einnahmen", group: "Staatliche Leistungen" },
  { id: "income-maintenance", family: "income", category: "Staat & Familie", label: "Unterhalt erhalten", kind: "passiveIncome", section: "Passive Einnahmen", group: "Staatliche Leistungen" },
  { id: "income-rent", family: "income", category: "Kapital & Vermietung", label: "Mieteinnahmen", kind: "passiveIncome", section: "Passive Einnahmen", group: "Vermietung" },
  { id: "income-interest", family: "income", category: "Kapital & Vermietung", label: "Zinsen", kind: "passiveIncome", section: "Passive Einnahmen", group: "Kapitalerträge" },
  { id: "income-dividends", family: "income", category: "Kapital & Vermietung", label: "Dividenden / Ausschüttungen", kind: "passiveIncome", section: "Passive Einnahmen", group: "Kapitalerträge" },
  { id: "income-participation", family: "income", category: "Kapital & Vermietung", label: "Beteiligungserträge", kind: "passiveIncome", section: "Passive Einnahmen", group: "Beteiligungen" },
  { id: "income-statutory-pension", family: "income", category: "Rente & Pension", label: "Gesetzliche Rente", kind: "pensionIncome", section: "Renten", group: "Renten & Pensionen" },
  { id: "income-company-pension", family: "income", category: "Rente & Pension", label: "Betriebsrente / Pension", kind: "pensionIncome", section: "Renten", group: "Renten & Pensionen" },
  { id: "income-private-pension", family: "income", category: "Rente & Pension", label: "Private Rente", kind: "pensionIncome", section: "Renten", group: "Renten & Pensionen" },
  { id: "income-other", family: "income", category: "Weitere Einnahmen", label: "Sonstige Einnahme", kind: "activeIncome", section: "Aktive Einnahmen", group: "Weitere Einnahmen" },

  { id: "expense-rent", family: "expense", category: "Wohnen", label: "Kaltmiete", kind: "privateExpense", section: "Private Ausgaben", group: "Wohnen" },
  { id: "expense-housing-costs", family: "expense", category: "Wohnen", label: "Nebenkosten / Hausgeld", kind: "privateExpense", section: "Private Ausgaben", group: "Wohnen" },
  { id: "expense-electricity", family: "expense", category: "Wohnen", label: "Strom", kind: "privateExpense", section: "Private Ausgaben", group: "Wohnen" },
  { id: "expense-heating", family: "expense", category: "Wohnen", label: "Gas / Heizung", kind: "privateExpense", section: "Private Ausgaben", group: "Wohnen" },
  { id: "expense-water", family: "expense", category: "Wohnen", label: "Wasser / Abwasser", kind: "privateExpense", section: "Private Ausgaben", group: "Wohnen" },
  { id: "expense-property-tax", family: "expense", category: "Wohnen", label: "Grundsteuer", kind: "privateExpense", section: "Private Ausgaben", group: "Wohnen" },
  { id: "expense-home-maintenance", family: "expense", category: "Wohnen", label: "Instandhaltung Wohnung / Haus", kind: "privateExpense", section: "Private Ausgaben", group: "Wohnen" },

  { id: "expense-groceries", family: "expense", category: "Haushalt & Alltag", label: "Lebensmittel", kind: "privateExpense", section: "Private Ausgaben", group: "Lebenshaltung" },
  { id: "expense-drugstore", family: "expense", category: "Haushalt & Alltag", label: "Drogerie & Haushaltsbedarf", kind: "privateExpense", section: "Private Ausgaben", group: "Lebenshaltung" },
  { id: "expense-clothing", family: "expense", category: "Haushalt & Alltag", label: "Kleidung & Schuhe", kind: "privateExpense", section: "Private Ausgaben", group: "Lebenshaltung" },
  { id: "expense-furniture", family: "expense", category: "Haushalt & Alltag", label: "Möbel & Haushaltsgeräte", kind: "privateExpense", section: "Private Ausgaben", group: "Lebenshaltung" },
  { id: "expense-pets", family: "expense", category: "Haushalt & Alltag", label: "Haustiere", kind: "privateExpense", section: "Private Ausgaben", group: "Lebenshaltung" },

  { id: "expense-car-financing", family: "expense", category: "Mobilität", label: "Auto-Leasing / Finanzierung", kind: "privateExpense", section: "Private Ausgaben", group: "Mobilität" },
  { id: "expense-fuel", family: "expense", category: "Mobilität", label: "Kraftstoff / Laden", kind: "privateExpense", section: "Private Ausgaben", group: "Mobilität" },
  { id: "expense-car-insurance", family: "expense", category: "Mobilität", label: "Kfz-Versicherung", kind: "privateExpense", section: "Private Ausgaben", group: "Mobilität" },
  { id: "expense-car-tax", family: "expense", category: "Mobilität", label: "Kfz-Steuer", kind: "privateExpense", section: "Private Ausgaben", group: "Mobilität" },
  { id: "expense-car-maintenance", family: "expense", category: "Mobilität", label: "Wartung / Reparatur / TÜV", kind: "privateExpense", section: "Private Ausgaben", group: "Mobilität" },
  { id: "expense-public-transport", family: "expense", category: "Mobilität", label: "ÖPNV / Bahn", kind: "privateExpense", section: "Private Ausgaben", group: "Mobilität" },
  { id: "expense-mobility-other", family: "expense", category: "Mobilität", label: "Fahrrad / Taxi / Sharing", kind: "privateExpense", section: "Private Ausgaben", group: "Mobilität" },

  { id: "expense-health-insurance", family: "expense", category: "Versicherungen & Gesundheit", label: "Kranken- / Pflegeversicherung", kind: "privateExpense", section: "Private Ausgaben", group: "Versicherungen" },
  { id: "expense-liability-insurance", family: "expense", category: "Versicherungen & Gesundheit", label: "Private Haftpflicht", kind: "privateExpense", section: "Private Ausgaben", group: "Versicherungen" },
  { id: "expense-household-insurance", family: "expense", category: "Versicherungen & Gesundheit", label: "Hausratversicherung", kind: "privateExpense", section: "Private Ausgaben", group: "Versicherungen" },
  { id: "expense-legal-insurance", family: "expense", category: "Versicherungen & Gesundheit", label: "Rechtsschutzversicherung", kind: "privateExpense", section: "Private Ausgaben", group: "Versicherungen" },
  { id: "expense-disability-insurance", family: "expense", category: "Versicherungen & Gesundheit", label: "Berufsunfähigkeitsversicherung", kind: "privateExpense", section: "Private Ausgaben", group: "Versicherungen" },
  { id: "expense-other-insurance", family: "expense", category: "Versicherungen & Gesundheit", label: "Sonstige Versicherungen", kind: "privateExpense", section: "Private Ausgaben", group: "Versicherungen" },
  { id: "expense-medical", family: "expense", category: "Versicherungen & Gesundheit", label: "Medikamente & Arzt", kind: "privateExpense", section: "Private Ausgaben", group: "Gesundheit" },
  { id: "expense-fitness", family: "expense", category: "Versicherungen & Gesundheit", label: "Fitness & Gesundheit", kind: "privateExpense", section: "Private Ausgaben", group: "Gesundheit" },

  { id: "expense-childcare", family: "expense", category: "Familie & Bildung", label: "Kinderbetreuung", kind: "privateExpense", section: "Private Ausgaben", group: "Familie" },
  { id: "expense-education", family: "expense", category: "Familie & Bildung", label: "Schule / Ausbildung", kind: "privateExpense", section: "Private Ausgaben", group: "Familie" },
  { id: "expense-maintenance", family: "expense", category: "Familie & Bildung", label: "Unterhalt gezahlt", kind: "privateExpense", section: "Private Ausgaben", group: "Familie" },
  { id: "expense-children", family: "expense", category: "Familie & Bildung", label: "Taschengeld / Kinderkosten", kind: "privateExpense", section: "Private Ausgaben", group: "Familie" },

  { id: "expense-mobile", family: "expense", category: "Kommunikation & Verträge", label: "Telefon & Mobilfunk", kind: "privateExpense", section: "Private Ausgaben", group: "Kommunikation" },
  { id: "expense-internet", family: "expense", category: "Kommunikation & Verträge", label: "Internet", kind: "privateExpense", section: "Private Ausgaben", group: "Kommunikation" },
  { id: "expense-broadcasting", family: "expense", category: "Kommunikation & Verträge", label: "Rundfunkbeitrag", kind: "privateExpense", section: "Private Ausgaben", group: "Kommunikation" },
  { id: "expense-subscriptions", family: "expense", category: "Kommunikation & Verträge", label: "Streaming & Abonnements", kind: "privateExpense", section: "Private Ausgaben", group: "Abonnements" },

  { id: "expense-restaurants", family: "expense", category: "Freizeit & Lebensstil", label: "Restaurant & Lieferdienst", kind: "privateExpense", section: "Private Ausgaben", group: "Freizeit" },
  { id: "expense-leisure", family: "expense", category: "Freizeit & Lebensstil", label: "Freizeit & Hobbys", kind: "privateExpense", section: "Private Ausgaben", group: "Freizeit" },
  { id: "expense-travel", family: "expense", category: "Freizeit & Lebensstil", label: "Urlaub & Reisen", kind: "privateExpense", section: "Private Ausgaben", group: "Freizeit" },
  { id: "expense-gifts", family: "expense", category: "Freizeit & Lebensstil", label: "Geschenke & Spenden", kind: "privateExpense", section: "Private Ausgaben", group: "Freizeit" },

  { id: "expense-loan", family: "expense", category: "Finanzen & Rücklagen", label: "Kreditrate / Ratenkauf", kind: "privateExpense", section: "Private Ausgaben", group: "Finanzen" },
  { id: "expense-bank-fees", family: "expense", category: "Finanzen & Rücklagen", label: "Kontoführung & Gebühren", kind: "privateExpense", section: "Private Ausgaben", group: "Finanzen" },
  { id: "expense-tax-payment", family: "expense", category: "Finanzen & Rücklagen", label: "Steuern / Nachzahlungen", kind: "privateExpense", section: "Private Ausgaben", group: "Finanzen" },
  { id: "expense-savings-plan", family: "expense", category: "Sparen Mittelfristig", label: "Sparplan / Rücklage", kind: "savings", section: "Sparen Mittelfristig", group: "Wertpapiere", savingsHorizon: "medium" },
  { id: "expense-emergency-fund", family: "expense", category: "Sparen Kurzfristig", label: "Notgroschen", kind: "savings", section: "Sparen Kurzfristig", group: "Liquidität", savingsHorizon: "short" },
  { id: "savings-liquidity", family: "expense", category: "Sparen Kurzfristig", label: "Liquidität / Tagesgeld", kind: "savings", section: "Sparen Kurzfristig", group: "Liquidität", savingsHorizon: "short" },
  { id: "savings-securities", family: "expense", category: "Sparen Mittelfristig", label: "Wertpapiere / Fonds / ETF", kind: "savings", section: "Sparen Mittelfristig", group: "Wertpapiere", savingsHorizon: "medium" },
  { id: "savings-precious-metals", family: "expense", category: "Sparen Mittelfristig", label: "Edelmetalle & Sachwerte", kind: "savings", section: "Sparen Mittelfristig", group: "Edelmetalle & Sachwerte", savingsHorizon: "medium" },
  { id: "savings-building-society", family: "expense", category: "Sparen Mittelfristig", label: "Bausparen", kind: "savings", section: "Sparen Mittelfristig", group: "Bausparen", savingsHorizon: "medium" },
  { id: "savings-crypto", family: "expense", category: "Sparen Mittelfristig", label: "Krypto", kind: "savings", section: "Sparen Mittelfristig", group: "Krypto", savingsHorizon: "medium" },
  { id: "savings-pension", family: "expense", category: "Sparen Langfristig", label: "Renten / Altersvorsorge", kind: "savings", section: "Sparen Langfristig", group: "Renten", savingsHorizon: "long" },

  { id: "expense-rental-property", family: "expense", category: "Vermietung", label: "Kosten vermietete Immobilie", kind: "objectExpense", section: "Objektaufwand", group: "Immobilien" },
  { id: "expense-rental-maintenance", family: "expense", category: "Vermietung", label: "Instandhaltung vermietete Immobilie", kind: "objectExpense", section: "Objektaufwand", group: "Immobilien" },
  { id: "expense-rental-house-money", family: "expense", category: "Vermietung", label: "Hausgeld vermietete Immobilie", kind: "objectExpense", section: "Objektaufwand", group: "Immobilien" },

  { id: "expense-business-office", family: "expense", category: "Geschäftlich", label: "Büro / Arbeitsmittel", kind: "businessExpense", section: "Geschäftliche Ausgaben", group: "Geschäftskosten" },
  { id: "expense-business-car", family: "expense", category: "Geschäftlich", label: "Fahrzeug geschäftlich", kind: "businessExpense", section: "Geschäftliche Ausgaben", group: "Geschäftskosten" },
  { id: "expense-business-marketing", family: "expense", category: "Geschäftlich", label: "Marketing / Werbung", kind: "businessExpense", section: "Geschäftliche Ausgaben", group: "Geschäftskosten" },
  { id: "expense-business-training", family: "expense", category: "Geschäftlich", label: "Fortbildung", kind: "businessExpense", section: "Geschäftliche Ausgaben", group: "Geschäftskosten" },
  { id: "expense-business-fees", family: "expense", category: "Geschäftlich", label: "Beiträge / Gebühren geschäftlich", kind: "businessExpense", section: "Geschäftliche Ausgaben", group: "Geschäftskosten" },
  { id: "expense-business-other", family: "expense", category: "Geschäftlich", label: "Sonstige Geschäftsausgabe", kind: "businessExpense", section: "Geschäftliche Ausgaben", group: "Geschäftskosten" },

  { id: "expense-tax-reserve", family: "expense", category: "Planungspositionen", label: "Steuer-Rücklage", kind: "taxReserve", section: "Steuer-Rücklage", group: "Steuern" },
  { id: "expense-depreciation", family: "expense", category: "Planungspositionen", label: "Abschreibung", kind: "depreciation", section: "Abschreibung", group: "Steuern" },
  { id: "expense-other", family: "expense", category: "Weitere Ausgaben", label: "Sonstige Ausgabe", kind: "privateExpense", section: "Private Ausgaben", group: "Sonstiges" }
];

const templateMap = new Map(HOUSEHOLD_TEMPLATES.map((template) => [template.id, template]));

export function householdFamilyForKind(kind) {
  return incomeKinds.has(kind) ? "income" : "expense";
}

export function savingsSectionForHorizon(horizon) {
  return savingsSectionMap.get(horizon) || savingsSectionMap.get("medium");
}

export function savingsHorizonForLine(line = {}) {
  if (line.kind !== "savings") return null;
  const template = getHouseholdTemplate(line.householdTemplateId);
  if (template?.savingsHorizon) return template.savingsHorizon;
  if (savingsSectionMap.has(line.savingsHorizon)) return line.savingsHorizon;
  const searchable = `${line.label || ""} ${line.group || ""} ${line.section || ""}`.toLocaleLowerCase("de-DE");
  if (/liquid|tagesgeld|notgroschen|kurzfrist/.test(searchable)) return "short";
  if (/rente|altersvorsorge|langfrist/.test(searchable)) return "long";
  return "medium";
}

export function templatesForFamily(family) {
  return HOUSEHOLD_TEMPLATES.filter((template) => template.family === family);
}

export function getHouseholdTemplate(templateId) {
  return templateMap.get(templateId) || null;
}

export function defaultGroupForKind(kind) {
  return {
    activeIncome: "Arbeit & Beruf",
    passiveIncome: "Weitere Einnahmen",
    pensionIncome: "Renten & Pensionen",
    privateExpense: "Lebenshaltung",
    savings: "Wertpapiere",
    objectExpense: "Immobilien",
    businessExpense: "Geschäftskosten",
    depreciation: "Steuern",
    taxReserve: "Steuern"
  }[kind] || "Sonstiges";
}

export function inferHouseholdTemplateId(line = {}) {
  const label = String(line.label || "").trim().toLocaleLowerCase("de-DE");
  if (!label) return null;
  const exactLabel = HOUSEHOLD_TEMPLATES.find((template) => template.label.toLocaleLowerCase("de-DE") === label && template.kind === line.kind);
  if (exactLabel) return exactLabel.id;
  const uniqueGroupMatches = HOUSEHOLD_TEMPLATES.filter((template) => template.kind === line.kind && template.group === line.group);
  return uniqueGroupMatches.length === 1 ? uniqueGroupMatches[0].id : null;
}

export function createHouseholdLine(templateId, monthlyAmount = 0, options = {}) {
  const template = getHouseholdTemplate(templateId);
  if (!template) throw new Error(`Unbekannte Haushaltsvorlage: ${templateId}`);
  const numericAmount = Number(monthlyAmount);
  const monthly = Array.isArray(options.monthly) ? Array.from({ length: 12 }, (_, monthIndex) => Number(options.monthly[monthIndex] || 0)) : Array.from({ length: 12 }, () => Number.isFinite(numericAmount) ? numericAmount : 0);
  const actualMode = options.actualMode === "manual" ? "manual" : "linked";
  return {
    id: options.id || `line-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    label: options.label || template.label,
    kind: template.kind,
    section: template.section,
    group: template.group,
    householdTemplateId: template.id,
    savingsHorizon: template.savingsHorizon || null,
    frequency: options.frequency || "monthly",
    startMonth: Number(options.startMonth ?? 0),
    endMonth: Number(options.endMonth ?? 11),
    share: options.share == null ? 1 : Number(options.share),
    comment: options.comment || "",
    monthly,
    actualMode,
    actualMonthly: actualMode === "manual"
      ? Array.from({ length: 12 }, (_, monthIndex) => Number(options.actualMonthly?.[monthIndex] || 0))
      : [...monthly]
  };
}

export function applyHouseholdTemplate(line, templateId) {
  const template = getHouseholdTemplate(templateId);
  if (!template) return { ...line, householdTemplateId: null };
  return {
    ...line,
    label: template.label,
    kind: template.kind,
    section: template.section,
    group: template.group,
    householdTemplateId: template.id,
    savingsHorizon: template.savingsHorizon || null
  };
}
