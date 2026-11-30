import { MONTH_NAMES, calculateCashflow, calculatePlan, roundMoney, validatePlan } from "./calculation-engine.js?v=1.1.0";
import { createCustomerPackage, verifyCustomerPackage } from "./cloud-package.js?v=1.1.0";
import { calculateContentHash, createFinanceDataStore, stableStringify } from "./data-store.js?v=1.1.0";
import { SyncConflictError, chooseSyncDirectory, listDirectoryCases, readCaseFromDirectory, supportsFolderSync, syncCaseToDirectory, writeWorkspaceBackup } from "./folder-sync.js?v=1.1.0";
import { HOUSEHOLD_STARTER_AREAS, SAVINGS_HORIZONS, applyHouseholdTemplate, createHouseholdLine, defaultGroupForKind, getHouseholdTemplate, householdFamilyForKind, inferHouseholdTemplateId, savingsHorizonForLine, savingsSectionForHorizon, templatesForFamily } from "./household-categories.js?v=1.1.0";
import { HOUSEHOLD_FREQUENCIES, analyzeHousehold, analyzeSavingsAllocation, createScheduledMonthlyValues, householdActualMode, householdLineSeries, householdScheduleLabel, inferHouseholdSchedule, normalizeHouseholdSchedule } from "./household-book.js?v=1.1.0";
import { OneDriveWorkspaceSync, isOneDriveConfigReady, normalizeOneDriveConfig } from "./onedrive-sync.js?v=1.1.0";

const euro = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const euroPrecise = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR", maximumFractionDigits: 2 });
const numberFormat = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 });
const storageKey = "finanzplanung-local-workspace";
const migrationKey = "finanzplanung-prototype-indexeddb-migrated";
const dataStore = createFinanceDataStore();
const typeLabels = { activeIncome: "Aktive Einnahmen", passiveIncome: "Passive Einnahmen", pensionIncome: "Renten", privateExpense: "Private Ausgaben", savings: "Sparen", objectExpense: "Objektaufwand", businessExpense: "Geschäftliche Ausgaben", depreciation: "Abschreibung", taxReserve: "Steuer-Rücklage" };
const assetLabels = { liquidity: "Liquidität", property: "Immobilie", security: "Wertpapier", crypto: "Krypto", preciousMetal: "Edelmetall", pension: "Private Rente", participation: "Beteiligung" };
const moduleLabels = { customers: "Meine Kunden", dashboard: "Dashboard", savings: "Sparen", liquidity: "Liquidität & Kredite", risk: "Risiko & Versicherungen", properties: "Immobilien", tracking: "Vermögenstracking", forecast: "Zukunftsplaner", income: "Einnahmen & Ausgaben", analysis: "Analyse", assets: "Vermögen & Kredite", simulation: "FID & Szenarioansicht", customer: "Kundendaten", notes: "Alarme & Notizen", access: "Zugriff & Teilen", exports: "Exporte" };
const autoRecalculationInputs = new Set(["withdrawal-mode", "desired-monthly-budget", "protected-liquidity-reserve", "withdrawal-years", "withdrawal-interest-rate", "one-time-fresh-money", "monthly-fresh-money", "forecast-year", "forecast-include-properties", "forecast-show-blue", "forecast-show-red", "forecast-show-table", "forecast-ignore-rent-expiry", "pension-entry-age", "pension-monthly-income", "fixed-pension-income", "pension-monthly-contribution", "savings-target-rate", "savings-target-amount", "tax-rate", "monthly-depreciation", "option-show-euro", "option-show-zero", "option-show-hints", "option-show-shares", "option-font-scale", "risk-death-years", "risk-additional-death", "risk-disability-percent", "risk-disability-minimum", "risk-include-debt", "risk-offset-assets"]);
const incomeKinds = Object.keys(typeLabels);
const assetTypes = Object.keys(assetLabels);
const MAX_CUSTOMER_PACKAGE_BYTES = 5 * 1024 * 1024;
const MAX_WORKSPACE_BACKUP_BYTES = 50 * 1024 * 1024;
let defaultPlan;
let currentPlan;
let currentResult;
let statusMessage = "Leere lokale Kundenakte bereit";
let historyStack = [];
let redoStack = [];
let collapsedIncomeGroups = new Set();
let customerDirectoryFilter = "active";
let customerDirectorySort = "updated";
let dragState = null;
let draggedIncomeId = null;
let autoRecalculationTimer = null;
let draftSaveTimer = null;
let draftSavePromise = null;
let lastPersistedPlan = "";
let currentRecordHash = null;
let caseRecords = [];
let versionRecords = [];
let auditRecords = [];
let scenarioRecords = [];
let exportRecords = [];
let databaseReady = false;
let syncDirectoryHandle = null;
let remoteCaseRecords = [];
let syncMessage = "Nicht verbunden";
let advisorProfile = null;
let oneDriveSync = null;
let oneDriveSyncConfig = null;
let oneDriveSyncState = null;
let oneDriveSyncTimer = null;
let oneDriveSyncPromise = null;
let oneDriveSyncBusy = false;
let oneDriveSyncMessage = "Noch kein Abgleich";

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function parseNumber(value) { return Number(String(value ?? "0").replace(",", ".")) || 0; }
function escapeHtml(value) { return String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#039;" })[character]); }
function setText(id, value) { document.querySelectorAll(`#${id}, [data-metric="${id}"]`).forEach((element) => { element.textContent = value; }); }
function formatEuro(value, precise = false) {
  const numericValue = Number(value || 0);
  if (currentPlan?.uiSettings?.showZero === false && numericValue === 0) return "–";
  if (currentPlan?.uiSettings?.showEuro === false) return numberFormat.format(numericValue);
  return (precise ? euroPrecise : euro).format(numericValue);
}
function formatPercent(value) { return `${Number(value || 0).toFixed(1).replace(".", ",")} %`; }
function sumObjectValues(value) { return Object.values(value || {}).reduce((total, entry) => total + Number(entry || 0), 0); }
function monthParts(value) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})/);
  return match ? { year: Number(match[1]), monthIndex: Number(match[2]) - 1 } : { year: new Date().getFullYear(), monthIndex: new Date().getMonth() };
}
function ageAtCalendarMonth(year, monthIndex) {
  const birth = String(currentPlan.customer?.birthDate || "").match(/^(\d{4})-(\d{2})/);
  return birth ? ((year - Number(birth[1])) * 12 + monthIndex - (Number(birth[2]) - 1)) / 12 : null;
}
function setFreedomTarget(year, monthIndex) {
  const normalizedMonth = Math.min(11, Math.max(0, Number(monthIndex || 0)));
  currentPlan.forecastSettings.forecastYear = Number(year);
  currentPlan.forecastSettings.fidMonth = normalizedMonth;
  currentPlan.forecastSettings.financialFreedomDate = `${Number(year)}-${String(normalizedMonth + 1).padStart(2, "0")}-01`;
  currentPlan.forecastSettings.financialFreedomAge = ageAtCalendarMonth(Number(year), normalizedMonth);
}
function setFreedomTargetByAge(age) {
  const birth = String(currentPlan.customer?.birthDate || "").match(/^(\d{4})-(\d{2})/);
  if (!birth) {
    currentPlan.forecastSettings.financialFreedomAge = Number(age);
    currentPlan.forecastSettings.financialFreedomDate = "";
    return;
  }
  const totalMonths = Math.round(Number(age) * 12);
  const date = new Date(Date.UTC(Number(birth[1]), Number(birth[2]) - 1 + totalMonths, 1));
  setFreedomTarget(date.getUTCFullYear(), date.getUTCMonth());
}
function setPensionTargetByAge(age) {
  currentPlan.forecastSettings.pensionSettings = currentPlan.forecastSettings.pensionSettings || {};
  const normalizedAge = Math.max(0, Number(age || 0));
  const birth = String(currentPlan.customer?.birthDate || "").match(/^(\d{4})-(\d{2})/);
  currentPlan.forecastSettings.pensionSettings.entryAge = normalizedAge;
  if (!birth) return;
  const totalMonths = Math.round(normalizedAge * 12);
  const date = new Date(Date.UTC(Number(birth[1]), Number(birth[2]) - 1 + totalMonths, 1));
  currentPlan.forecastSettings.pensionSettings.entryDate = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-01`;
}
function chartValueLabel(value) {
  const numericValue = Number(value || 0);
  if (Math.abs(numericValue) >= 1000) return `${(numericValue / 1000).toFixed(1).replace(".", ",")}k €`;
  return `${numberFormat.format(numericValue)} €`;
}
function svgLineChart(values, labels, options = {}) {
  const width = 960;
  const height = 340;
  const padding = { top: 24, right: 30, bottom: 48, left: 82 };
  const numericValues = values.map((value) => Number(value || 0));
  const minimum = Math.min(0, ...numericValues);
  const maximum = Math.max(1, ...numericValues);
  const range = Math.max(maximum - minimum, 1);
  const x = (index) => padding.left + (index / Math.max(values.length - 1, 1)) * (width - padding.left - padding.right);
  const y = (value) => padding.top + ((maximum - Number(value || 0)) / range) * (height - padding.top - padding.bottom);
  const zeroY = y(0);
  const points = numericValues.map((value, index) => `${x(index)},${y(value)}`);
  const ticks = [maximum, maximum / 2, 0, minimum / 2, minimum].filter((value, index, all) => all.findIndex((candidate) => Math.abs(candidate - value) < 0.01) === index);
  const grid = ticks.map((value) => `<line x1="${padding.left}" y1="${y(value)}" x2="${width - padding.right}" y2="${y(value)}" class="chart-grid-line"></line><text x="${padding.left - 10}" y="${y(value) + 4}" text-anchor="end" class="chart-axis-label">${chartValueLabel(value)}</text>`).join("");
  const labelStep = Math.max(1, Math.ceil(labels.length / 8));
  const axisLabels = labels.map((label, index) => (index % labelStep === 0 || index === labels.length - 1) ? `<text x="${x(index)}" y="${height - 14}" text-anchor="middle" class="chart-axis-label">${escapeHtml(label)}</text>` : "").join("");
  const areaPath = numericValues.length ? `M ${x(0)} ${zeroY} L ${points.join(" L ")} L ${x(numericValues.length - 1)} ${zeroY} Z` : "";
  const linePath = points.length ? `M ${points.join(" L ")}` : "";
  const circles = numericValues.map((value, index) => `<circle cx="${x(index)}" cy="${y(value)}" r="5" class="chart-point" data-tracking-point="${index}" data-value="${escapeHtml(formatEuro(value, true))}"><title>${escapeHtml(labels[index] || "")} · ${escapeHtml(formatEuro(value, true))}</title></circle>`).join("");
  return `<svg class="line-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(options.ariaLabel || "Zeitentwicklung")}"><g>${grid}</g><line x1="${padding.left}" y1="${zeroY}" x2="${width - padding.right}" y2="${zeroY}" class="chart-zero-line"></line><path d="${areaPath}" fill="${options.areaColor || "#dcecf0"}" class="chart-area"></path><path d="${linePath}" stroke="${options.color || "#4671a8"}" class="chart-line"></path>${circles}${axisLabels}</svg>`;
}
function dashboardCashflowChart(entries) {
  const width = 800;
  const height = 280;
  const padding = { top: 18, right: 24, bottom: 42, left: 56 };
  const income = entries.map((entry) => Number(entry.grossIncome || 0));
  const expenses = entries.map((entry) => -Math.abs(Number(entry.privateExpense || 0)));
  const cashflow = entries.map((entry) => Number(entry.cashflow || 0));
  const minimum = Math.min(-1, ...expenses, ...cashflow);
  const maximum = Math.max(1, ...income, ...cashflow);
  const range = Math.max(maximum - minimum, 1);
  const x = (index) => padding.left + (index / Math.max(entries.length - 1, 1)) * (width - padding.left - padding.right);
  const y = (value) => padding.top + ((maximum - Number(value || 0)) / range) * (height - padding.top - padding.bottom);
  const zeroY = y(0);
  const area = (values) => `M ${x(0)} ${zeroY} L ${values.map((value, index) => `${x(index)} ${y(value)}`).join(" L ")} L ${x(values.length - 1)} ${zeroY} Z`;
  const line = cashflow.map((value, index) => `${x(index)},${y(value)}`).join(" ");
  const gridValues = [maximum, maximum / 2, 0, minimum / 2, minimum].filter((value, index, all) => all.findIndex((candidate) => Math.abs(candidate - value) < 0.01) === index);
  const grid = gridValues.map((value) => `<line x1="${padding.left}" y1="${y(value)}" x2="${width - padding.right}" y2="${y(value)}" class="chart-grid-line"></line><text x="${padding.left - 9}" y="${y(value) + 4}" text-anchor="end" class="chart-axis-label">${chartValueLabel(value)}</text>`).join("");
  const labels = entries.map((entry, index) => `<text x="${x(index)}" y="${height - 14}" text-anchor="middle" class="chart-axis-label">${MONTH_NAMES[index].slice(0, 3)}</text>`).join("");
  const points = cashflow.map((value, index) => `<circle cx="${x(index)}" cy="${y(value)}" r="3.5" class="dashboard-cashflow-point"><title>${MONTH_NAMES[index]} · ${escapeHtml(formatEuro(value, true))}</title></circle>`).join("");
  return `<div class="dashboard-cashflow-visual"><svg class="dashboard-cashflow-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Cash Flow mit Einnahmen, privaten Ausgaben und Cash Flow">${grid}<line x1="${padding.left}" y1="${zeroY}" x2="${width - padding.right}" y2="${zeroY}" class="chart-zero-line"></line><path d="${area(income)}" fill="#75a890" class="cashflow-income-area"></path><path d="${area(expenses)}" fill="#b72b3f" class="cashflow-expense-area"></path><polyline points="${line}" class="cashflow-line"></polyline>${points}${labels}</svg><div class="dashboard-chart-legend"><span><i class="legend-swatch income"></i>Einnahmen gesamt</span><span><i class="legend-swatch expense"></i>Ausgaben Privat</span><span><i class="legend-swatch cashflow"></i>Cash Flow</span></div></div>`;
}

function normalizePlan(plan) {
  const normalized = clone(plan);
  normalized.schemaVersion = "1.0";
  normalized.caseVersionId = normalized.caseVersionId || `case-${Date.now()}`;
  normalized.customer = normalized.customer || { displayName: "Neue Kundenakte", birthDate: "" };
  const customerNameParts = String(normalized.customer.displayName || "").trim().split(/\s+/).filter(Boolean);
  normalized.customer.firstName = normalized.customer.firstName || customerNameParts[0] || "";
  normalized.customer.lastName = normalized.customer.lastName || customerNameParts.slice(1).join(" ") || "";
  normalized.customer.email = normalized.customer.email || "";
  normalized.customer.partner = normalized.customer.partner ? { firstName: "", lastName: "", email: "", birthDate: "", ...normalized.customer.partner } : null;
  normalized.customer.caseLabel = normalized.customer.caseLabel || normalized.caseVersionId || "Noch nicht benannt";
  normalized.assets = Array.isArray(normalized.assets) ? normalized.assets : [];
  normalized.assets = normalized.assets.map((asset) => ({ annualYield: 0, useIndividualYield: false, monthlyContribution: null, monthlyCashflow: 0, purchasePrice: 0, rent: 0, monthlyGrossRent: 0, operatingCosts: 0, houseMoney: 0, managementCosts: 0, maintenanceReserve: 0, vacancyReserve: 0, propertyTaxMonthly: 0, otherPropertyCosts: 0, cashflowMode: "manual", propertyUse: "investment", lastRentIncrease: "", saleValue: null, saleCosts: 0, saleCostsRate: 0, equityShare: 0, startDate: "", endDate: "", isForecastRelevant: true, ...asset }));
  normalized.liabilities = Array.isArray(normalized.liabilities) ? normalized.liabilities : [];
  normalized.liabilities = normalized.liabilities.map((loan) => ({ bank: "", loanNumber: "", startDate: "", endDate: "", originalAmount: 0, monthlyPayment: 0, repaymentMode: "declining-rate", repaymentFreeMonths: 0, termMonths: 0, extraRepayments: [], assetType: "", propertyId: "", ...loan }));
  const legacyTestProperty = normalized.assets.find((asset) => asset.id === "asset-property-1" && asset.type === "property" && /^TEST\b/i.test(asset.label || ""));
  const legacyTestLoan = normalized.liabilities.find((loan) => loan.id === "loan-1" && !loan.propertyId && !loan.assetType && /^TEST\b/i.test(loan.label || ""));
  if (legacyTestProperty && legacyTestLoan) {
    legacyTestLoan.assetType = "property";
    legacyTestLoan.propertyId = legacyTestProperty.id;
  }
  normalized.incomeExpense = normalized.incomeExpense || { taxRate: 0, monthlyDepreciation: 0, lines: [] };
  normalized.incomeExpense.sectionSettings = normalized.incomeExpense.sectionSettings || {};
  normalized.incomeExpense.lines = (normalized.incomeExpense.lines || []).map((line) => {
    const kind = line.kind || "activeIncome";
    const group = line.group || defaultGroupForKind(kind);
    const storedTemplate = getHouseholdTemplate(line.householdTemplateId);
    const householdTemplateId = storedTemplate?.family === householdFamilyForKind(kind) ? storedTemplate.id : inferHouseholdTemplateId({ ...line, kind, group });
    const schedule = normalizeHouseholdSchedule(line);
    const savingsHorizon = kind === "savings" ? savingsHorizonForLine({ ...line, kind, group, householdTemplateId, savingsHorizon: storedTemplate?.savingsHorizon || line.savingsHorizon }) : null;
    const legacySection = line.section === "Sparen" ? "" : line.section;
    const section = kind === "savings" ? storedTemplate?.section || legacySection || savingsSectionForHorizon(savingsHorizon) : line.section || typeLabels[kind] || "Sonstiges";
    const monthly = Array.from({ length: 12 }, (_, index) => Number(line.monthly?.[index] || 0));
    const storedActual = Array.from({ length: 12 }, (_, index) => Number(line.actualMonthly?.[index] || 0));
    const actualMode = householdActualMode({ ...line, monthly, actualMonthly: storedActual });
    return { comment: "", section, group, householdTemplateId, savingsHorizon, share: 1, ...line, section, group, householdTemplateId, savingsHorizon, frequency: schedule.frequency, startMonth: schedule.startMonth, endMonth: schedule.endMonth, share: line.share == null ? 1 : Number(line.share), monthly, actualMode, actualMonthly: actualMode === "manual" ? storedActual : [...monthly] };
  });
  normalized.forecastSettings = normalized.forecastSettings || {};
  if (!normalized.forecastSettings.projectionStartDate) {
    const now = new Date();
    normalized.forecastSettings.projectionStartDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  }
  normalized.forecastSettings.financialFreedomDate = normalized.forecastSettings.financialFreedomDate || "";
  normalized.forecastSettings.withdrawalMode = normalized.forecastSettings.withdrawalMode === "automatic" ? "automatic" : "desired-budget";
  normalized.forecastSettings.desiredMonthlyBudget = Math.max(0, Number(normalized.forecastSettings.desiredMonthlyBudget || 0));
  normalized.forecastSettings.protectedLiquidityReserve = Math.max(0, Number(normalized.forecastSettings.protectedLiquidityReserve || 0));
  normalized.forecastSettings.freshMoney = { oneTime: 0, monthly: 0, targetType: "liquidity", byType: { oneTime: {}, monthly: {} }, ...(normalized.forecastSettings.freshMoney || {}) };
  normalized.forecastSettings.freshMoney.byType = { oneTime: {}, monthly: {}, ...(normalized.forecastSettings.freshMoney.byType || {}) };
  if (!Object.keys(normalized.forecastSettings.freshMoney.byType.oneTime).length && Number(normalized.forecastSettings.freshMoney.oneTime || 0)) normalized.forecastSettings.freshMoney.byType.oneTime[normalized.forecastSettings.freshMoney.targetType || "liquidity"] = Number(normalized.forecastSettings.freshMoney.oneTime);
  if (!Object.keys(normalized.forecastSettings.freshMoney.byType.monthly).length && Number(normalized.forecastSettings.freshMoney.monthly || 0)) normalized.forecastSettings.freshMoney.byType.monthly[normalized.forecastSettings.freshMoney.targetType || "liquidity"] = Number(normalized.forecastSettings.freshMoney.monthly);
  normalized.forecastSettings.annualReturns = normalized.forecastSettings.annualReturns || {};
  normalized.forecastSettings.capitalSelection = normalized.forecastSettings.capitalSelection || { types: ["liquidity", "security", "preciousMetal"] };
  normalized.forecastSettings.capitalSelection.types = Array.isArray(normalized.forecastSettings.capitalSelection.types) && normalized.forecastSettings.capitalSelection.types.length
    ? [...new Set(normalized.forecastSettings.capitalSelection.types.filter(Boolean))]
    : ["liquidity", "security", "preciousMetal"];
  normalized.forecastSettings.includeProperties = normalized.forecastSettings.includeProperties !== false;
  normalized.forecastSettings.showBlue = normalized.forecastSettings.showBlue !== false;
  normalized.forecastSettings.showRed = normalized.forecastSettings.showRed !== false;
  normalized.forecastSettings.showTable = normalized.forecastSettings.showTable !== false;
  normalized.forecastSettings.tableYears = Math.max(1, Number(normalized.forecastSettings.tableYears || normalized.forecastSettings.withdrawalYears || 10));
  normalized.forecastSettings.tablePeriod = normalized.forecastSettings.tablePeriod === "yearly" ? "yearly" : "monthly";
  normalized.forecastSettings.ignoreRentExpiry = normalized.forecastSettings.ignoreRentExpiry === true;
  normalized.forecastSettings.fidMonth = Number(normalized.forecastSettings.fidMonth || 0);
  normalized.forecastSettings.phaseMonth = Math.max(0, Number(normalized.forecastSettings.phaseMonth || 0));
  normalized.forecastSettings.financialFreedomAge = normalized.forecastSettings.financialFreedomAge == null ? null : Number(normalized.forecastSettings.financialFreedomAge);
  normalized.forecastSettings.fidComponents = Array.isArray(normalized.forecastSettings.fidComponents) ? normalized.forecastSettings.fidComponents : null;
  normalized.forecastSettings.pensionSettings = { entryAge: 67, entryDate: "", monthlyIncome: 0, fixedIncome: 0, monthlyContribution: 0, mode: "rente", yieldRate: 0, ...(normalized.forecastSettings.pensionSettings || {}) };
  normalized.savingsSettings = normalized.savingsSettings || { targetRate: 0, targetAmount: 0 };
  normalized.riskContracts = Array.isArray(normalized.riskContracts) ? normalized.riskContracts.map((contract) => ({ provider: "", policyNumber: "", startDate: "", endDate: "", monthlyPremium: 0, annualIncrease: 0, notes: "", ...contract })) : [];
  normalized.riskSettings = { deathNeedYears: 10, additionalDeathNeed: 0, includeLiabilitiesInDeathNeed: false, offsetPositiveNetWorth: true, disabilityNeedPercent: 100, disabilityMinimumNeed: 0, ...(normalized.riskSettings || {}) };
  normalized.trackingSnapshots = (Array.isArray(normalized.trackingSnapshots) ? normalized.trackingSnapshots : []).map((snapshot, index) => ({ id: snapshot.id || `snapshot-${snapshot.date || index}`, ...snapshot }));
  normalized.notes = Array.isArray(normalized.notes) ? normalized.notes : [];
  normalized.uiSettings = { showEuro: true, showZero: true, showHints: true, showShares: true, fontScale: 1, incomeValueMode: "plan", ...(normalized.uiSettings || {}) };
  normalized.uiSettings.incomeValueMode = normalized.uiSettings.incomeValueMode === "actual" ? "actual" : "plan";
  normalized.versionNumber = Number(normalized.versionNumber || 1);
  normalized.updatedAt = normalized.updatedAt || null;
  return normalized;
}

function assertImportablePlan(plan) {
  const errors = validatePlan(plan).filter((warning) => warning.severity === "error");
  if (!plan?.customer || typeof plan.customer !== "object" || Array.isArray(plan.customer)) errors.unshift({ message: "Kundendaten fehlen oder besitzen ein ungültiges Format" });
  if (String(plan.customer?.displayName || "").length > 200) errors.unshift({ message: "Kundenname ist zu lang" });
  if (errors.length) throw new Error(`Datenprüfung fehlgeschlagen: ${errors.slice(0, 4).map((entry) => entry.message).join("; ")}${errors.length > 4 ? `; ${errors.length - 4} weitere` : ""}`);
  return plan;
}

function serializeComparablePlan(plan) {
  const comparable = normalizePlan(plan);
  const forecastYear = Number(String(comparable.forecastSettings.projectionStartDate || "").slice(0, 4) || new Date().getFullYear());
  const birthYear = Number(String(comparable.customer?.birthDate || "").slice(0, 4));
  const currentAge = Number.isFinite(birthYear) ? Math.max(0, forecastYear - birthYear) : null;
  const freedomAge = comparable.forecastSettings.financialFreedomAge;
  if (currentAge != null && (freedomAge == null || Number(freedomAge) === currentAge)) comparable.forecastSettings.financialFreedomAge = null;
  return stableStringify(comparable);
}

function formatDateTime(value, fallback = "–") {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return fallback;
  return new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function makeBlankPlan() {
  const plan = normalizePlan(clone(defaultPlan));
  plan.caseVersionId = `case-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  plan.versionNumber = 1;
  plan.createdAt = null;
  plan.updatedAt = null;
  plan.customer = { displayName: "Neue Kundenakte", birthDate: "", caseLabel: "Noch nicht benannt" };
  plan.assets = [];
  plan.liabilities = [];
  plan.incomeExpense.lines = [];
  plan.incomeExpense.taxRate = 0;
  plan.incomeExpense.monthlyDepreciation = 0;
  plan.riskContracts = [];
  plan.trackingSnapshots = [];
  plan.notes = [];
  plan.forecastSettings.freshMoney = { oneTime: 0, monthly: 0, targetType: "liquidity", byType: { oneTime: {}, monthly: {} } };
  plan.forecastSettings.fidComponents = null;
  return plan;
}

async function refreshRepositoryState() {
  if (!databaseReady || !currentPlan?.caseVersionId) return;
  [caseRecords, versionRecords, auditRecords, scenarioRecords, exportRecords] = await Promise.all([
    dataStore.listCases({ includeArchived: true }),
    dataStore.listVersions(currentPlan.caseVersionId),
    dataStore.listAuditEvents(currentPlan.caseVersionId),
    dataStore.listScenarios(currentPlan.caseVersionId),
    dataStore.listExports(currentPlan.caseVersionId)
  ]);
}

function scheduleDraftSave() {
  if (!databaseReady || !currentPlan?.caseVersionId) return;
  clearTimeout(draftSaveTimer);
  const serialized = serializeComparablePlan(currentPlan);
  if (serialized === lastPersistedPlan) {
    draftSaveTimer = null;
    dataStore.deleteDraft(currentPlan.caseVersionId).then(() => scheduleOneDriveSync()).catch(() => {});
    setText("draft-status", "Alle Änderungen lokal geschützt");
    return;
  }
  const caseId = currentPlan.caseVersionId;
  const snapshot = clone(currentPlan);
  setText("draft-status", "Ungesicherte Änderungen");
  draftSaveTimer = setTimeout(() => {
    draftSaveTimer = null;
    setText("draft-status", "Entwurf wird gesichert …");
    draftSavePromise = dataStore.saveDraft(caseId, snapshot)
      .then(() => { setText("draft-status", "Entwurf automatisch gesichert"); scheduleOneDriveSync(); })
      .catch((error) => { setText("draft-status", `Sicherungsfehler: ${error.message}`); throw error; })
      .finally(() => { draftSavePromise = null; });
  }, 650);
}

async function flushPendingDraft() {
  if (draftSaveTimer && databaseReady && currentPlan?.caseVersionId) {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = null;
    const caseId = currentPlan.caseVersionId;
    const snapshot = clone(currentPlan);
    if (serializeComparablePlan(snapshot) !== lastPersistedPlan) {
      setText("draft-status", "Entwurf wird gesichert …");
      draftSavePromise = dataStore.saveDraft(caseId, snapshot).then((record) => { scheduleOneDriveSync(); return record; });
    }
  }
  if (draftSavePromise) await draftSavePromise;
}

async function openCase(caseId, targetTab = "dashboard") {
  await flushPendingDraft();
  const record = await dataStore.getCase(caseId);
  if (!record) throw new Error("Die ausgewählte Kundenakte wurde nicht gefunden");
  const draft = await dataStore.getDraft(caseId);
  const draftIsNewer = draft && (!record.updatedAt || String(draft.updatedAt) > String(record.updatedAt));
  const persistedPlan = normalizePlan(record.plan);
  currentRecordHash = record.contentHash || null;
  currentPlan = normalizePlan(draftIsNewer ? draft.plan : persistedPlan);
  lastPersistedPlan = serializeComparablePlan(persistedPlan);
  historyStack = [];
  redoStack = [];
  collapsedIncomeGroups.clear();
  await dataStore.setSetting("activeCaseId", caseId);
  await refreshRepositoryState();
  statusMessage = draftIsNewer ? "Automatisch gesicherten Entwurf wiederhergestellt" : `Kundenakte geöffnet · Version ${record.versionNumber}`;
  renderAll();
  activateTab(targetTab);
}

function scenarioAssumptions(plan) {
  return {
    forecastSettings: clone(plan.forecastSettings),
    savingsSettings: clone(plan.savingsSettings),
    riskSettings: clone(plan.riskSettings || {})
  };
}

function planWithScenario(plan, scenario) {
  const candidate = clone(plan);
  candidate.forecastSettings = { ...candidate.forecastSettings, ...clone(scenario.assumptions?.forecastSettings || {}) };
  candidate.savingsSettings = { ...candidate.savingsSettings, ...clone(scenario.assumptions?.savingsSettings || {}) };
  candidate.riskSettings = { ...(candidate.riskSettings || {}), ...clone(scenario.assumptions?.riskSettings || {}) };
  return normalizePlan(candidate);
}

function lineTotal(line, mode = "plan") { return roundMoney(householdLineSeries(line, mode).reduce((total, value) => total + value, 0)); }
function syncLinkedHouseholdActual(line) {
  line.actualMode = "linked";
  line.actualMonthly = [...line.monthly];
}
function beginManualHouseholdActual(line) {
  if (householdActualMode(line) !== "manual") line.actualMonthly = [...line.monthly];
  line.actualMode = "manual";
}
function householdScheduleAmount(line) { return Number((line.monthly || []).find((value) => Number(value) !== 0) || 0); }
function setHouseholdSchedule(line, amount, frequency = line.frequency, startMonth = line.startMonth, endMonth = line.endMonth) {
  const normalizedFrequency = HOUSEHOLD_FREQUENCIES.some((entry) => entry.id === frequency) ? frequency : "monthly";
  const normalizedStart = Math.max(0, Math.min(11, Number(startMonth || 0)));
  const normalizedEnd = ["oneTime", "yearly"].includes(normalizedFrequency) ? normalizedStart : Math.max(normalizedStart, Math.min(11, Number(endMonth ?? 11)));
  line.frequency = normalizedFrequency;
  line.startMonth = normalizedStart;
  line.endMonth = normalizedEnd;
  line.monthly = createScheduledMonthlyValues(amount, normalizedFrequency, normalizedStart, normalizedEnd);
  syncLinkedHouseholdActual(line);
}
function getLine(lineId) { return currentPlan.incomeExpense.lines.find((line) => line.id === lineId); }
function getAsset(assetId) { return currentPlan.assets.find((asset) => asset.id === assetId); }
function getLoan(loanId) { return currentPlan.liabilities.find((loan) => loan.id === loanId); }
function getRisk(riskId) { return currentPlan.riskContracts.find((contract) => contract.id === riskId); }
function getSnapshot(snapshotId) { return currentPlan.trackingSnapshots.find((snapshot) => snapshot.id === snapshotId); }
function getNote(noteId) { return currentPlan.notes.find((note) => note.id === noteId); }
function rememberHistory() {
  const snapshot = JSON.stringify(currentPlan);
  if (historyStack[historyStack.length - 1] === snapshot) return;
  historyStack.push(snapshot);
  if (historyStack.length > 40) historyStack.shift();
  redoStack = [];
}
function updateHistoryButtons() {
  document.getElementById("undo-action").disabled = historyStack.length === 0;
  document.getElementById("redo-action").disabled = redoStack.length === 0;
}
function undoChange() {
  if (!historyStack.length) return;
  redoStack.push(JSON.stringify(currentPlan));
  currentPlan = normalizePlan(JSON.parse(historyStack.pop()));
  statusMessage = "Letzte lokale Änderung zurückgenommen";
  renderAll();
}
function redoChange() {
  if (!redoStack.length) return;
  historyStack.push(JSON.stringify(currentPlan));
  currentPlan = normalizePlan(JSON.parse(redoStack.pop()));
  statusMessage = "Lokale Änderung wiederhergestellt";
  renderAll();
}

function renderValidationStatus() {
  const container = document.getElementById("calculation-warnings");
  if (!container) return;
  const warnings = currentResult.warnings || [];
  container.hidden = warnings.length === 0;
  container.innerHTML = warnings.length ? `<strong>${warnings.length} Datenhinweis${warnings.length === 1 ? "" : "e"}</strong><span>${warnings.slice(0, 3).map((warning) => escapeHtml(warning.message)).join(" · ")}${warnings.length > 3 ? ` · +${warnings.length - 3} weitere` : ""}</span><small>Rechenregel ${escapeHtml(currentResult.policyVersion || "unbekannt")}</small>` : "";
}

function signedBarChart(rows, { ariaLabel = "Gegenüberstellung positiver und negativer Werte", compact = false } = {}) {
  const entries = rows.map((row) => ({ ...row, value: Number(row.value || 0) }));
  const maximum = Math.max(...entries.map((row) => Math.abs(row.value)), 1);
  const scale = `<div class="signed-bar-scale"><span>${formatEuro(-maximum)}</span><em>0</em><span>+${formatEuro(maximum)}</span></div>`;
  const bars = entries.map((row) => {
    const direction = row.value < 0 ? "negative" : "positive";
    const width = row.value === 0 ? 0 : Math.max(compact ? 2 : 3, Math.round((Math.abs(row.value) / maximum) * 50));
    const tone = row.tone || direction;
    return `<div class="signed-bar-row"><span>${escapeHtml(row.label)}</span><div class="signed-bar-track" aria-hidden="true"><i class="signed-bar ${direction} ${tone}" style="width:${width}%"></i></div><strong class="${direction === "negative" ? "negative-value" : "positive-value"}">${formatEuro(row.value, true)}</strong></div>`;
  }).join("");
  return `<div class="signed-bar-chart ${compact ? "compact" : ""}" role="img" aria-label="${escapeHtml(ariaLabel)}">${scale}${bars}</div>`;
}

function renderDashboard() {
  setText("gross-assets", formatEuro(currentResult.balance.grossAssets));
  setText("net-worth", formatEuro(currentResult.balance.netWorth));
  setText("average-cashflow", formatEuro(currentResult.cashflow.averageCashflow));
  setText("fid-raw", formatEuro(currentResult.forecast.fidRaw, true));
  setText("forecast-net-worth", formatEuro(currentResult.forecast.startNetWorth));
  setText("withdrawal", formatEuro(currentResult.forecast.selectedMonthlyWithdrawal ?? currentResult.forecast.monthlyWithdrawal, true));
  setText("available-capital", formatEuro(currentResult.forecast.availableCapital));
  setText("annual-income", formatEuro(currentResult.cashflow.annual.grossIncome));
  setText("annual-cashflow", formatEuro(currentResult.cashflow.annual.cashflow));
  setText("annual-cashflow", formatEuro(currentResult.cashflow.annual.cashflow));
  setText("dashboard-savings-rate", formatPercent(currentResult.savings.savingsRate));
  setText("liquidity-total", formatEuro(currentResult.liquidity.liquidityTotal));
  setText("property-value", formatEuro(currentResult.properties.propertyValue));
  setText("credit-payment", formatEuro(currentResult.liquidity.monthlyCreditPayment));
  setText("customer-name", currentPlan.customer.displayName);
  setText("version-id", `${currentPlan.caseVersionId} · Version ${currentPlan.versionNumber}`);
  setText("status", statusMessage);
  const dashboardPanel = document.querySelector('[data-panel="dashboard"]');
  if (!document.getElementById("dashboard-insights")) dashboardPanel.querySelector(".card-grid").insertAdjacentHTML("afterend", `<div class="dashboard-insights" id="dashboard-insights"><section class="panel inset"><div class="panel-heading"><div><p class="eyebrow">FID-Übersicht</p><h3>Monatlicher Netto-Cashflow</h3></div><button class="secondary" data-tab="simulation">Details</button></div><div class="fid-mini" id="dashboard-fid"></div></section><section class="panel inset"><div class="panel-heading"><div><p class="eyebrow">Vermögensverteilung</p><h3>Aktueller Bestand</h3></div><button class="secondary" data-tab="analysis">Analyse</button></div><div id="dashboard-distribution"></div></section><section class="panel inset"><div class="panel-heading"><div><p class="eyebrow">Abzüge</p><h3>Verbindlichkeiten</h3></div><button class="secondary" data-tab="liquidity">Öffnen</button></div><div class="dashboard-deduction" id="dashboard-deductions"></div></section></div>`);
  const fidComponents = currentResult.forecast.fidComponents.filter((component) => component.enabled).map((component) => [component.label, component.value]);
  const fidMaximum = Math.max(...fidComponents.map(([, value]) => Math.abs(value)), 1);
  const fidScale = `<div class="fid-mini-scale"><span></span><div><small>${formatEuro(-fidMaximum)}</small><em>0</em><small>+${formatEuro(fidMaximum)}</small></div><span></span></div>`;
  const fidRows = fidComponents.map(([label, value]) => {
    const numericValue = Number(value || 0);
    const direction = numericValue < 0 ? "negative" : "positive";
    const width = numericValue === 0 ? 0 : Math.max(2, Math.round((Math.abs(numericValue) / fidMaximum) * 50));
    return `<div class="fid-mini-row"><span>${label}</span><div class="fid-mini-track" role="img" aria-label="${escapeHtml(label)} ${escapeHtml(formatEuro(numericValue, true))}"><i class="fid-mini-bar ${direction}" style="width:${width}%"></i></div><b class="${direction === "negative" ? "negative-value" : "positive-value"}">${formatEuro(numericValue, true)}</b></div>`;
  }).join("");
  document.getElementById("dashboard-fid").innerHTML = fidScale + fidRows;
  const distribution = Object.entries(currentResult.balance.byType).filter(([, value]) => Number(value || 0) > 0).sort(([, first], [, second]) => second - first);
  document.getElementById("dashboard-distribution").innerHTML = distribution.map(([type, value]) => `<div class="metric-list-row"><span>${escapeHtml(assetLabels[type] || type)}</span><b>${formatEuro(value)} <small>${formatPercent(currentResult.balance.assetShares[type] || 0)}</small></b></div>`).join("") || "<p>Keine Vermögenswerte erfasst</p>";
  document.getElementById("dashboard-deductions").innerHTML = `<div class="metric-list-row"><span>Kredite</span><b class="negative-value">${formatEuro(currentResult.balance.liabilities)}</b></div><div class="metric-list-row"><span>Nettovermögen</span><b>${formatEuro(currentResult.balance.netWorth)}</b></div>`;
  const assetRows = currentPlan.assets.map((asset) => {
    const share = currentResult.balance.assetShares[asset.type] || 0;
    const shareCell = currentPlan.uiSettings.showShares === false ? "" : `<td>${formatPercent(share)}</td>`;
    return `<tr><td>${escapeHtml(asset.label)}</td><td>${assetLabels[asset.type] || escapeHtml(asset.type)}</td><td>${formatEuro(asset.currentValue)}</td>${shareCell}</tr>`;
  }).join("");
  document.getElementById("dashboard-assets-body").innerHTML = assetRows || `<tr><td colspan="4">Keine Vermögenswerte erfasst</td></tr>`;
  const forecastChart = document.getElementById("forecast-chart");
  forecastChart.classList.add("cashflow-chart-container");
  forecastChart.innerHTML = dashboardCashflowChart(currentResult.cashflow.monthly);
}

function householdTemplateOptions(family, selectedId = null, includeCustom = false) {
  const templates = templatesForFamily(family);
  const categories = new Map();
  templates.forEach((template) => {
    if (!categories.has(template.category)) categories.set(template.category, []);
    categories.get(template.category).push(template);
  });
  const selectedTemplate = getHouseholdTemplate(selectedId);
  const customSelected = !selectedTemplate || selectedTemplate.family !== family;
  const customLabel = family === "income" ? "Eigene Einnahme" : "Eigene Ausgabe";
  const customOption = includeCustom ? `<option value="" ${customSelected ? "selected" : ""}>${customLabel}</option>` : "";
  const groupedOptions = [...categories].map(([category, entries]) => `<optgroup label="${escapeHtml(category)}">${entries.map((template) => `<option value="${template.id}" ${template.id === selectedId ? "selected" : ""}>${escapeHtml(template.label)}</option>`).join("")}</optgroup>`).join("");
  return `${customOption}${groupedOptions}`;
}

function openHouseholdEntryModal(family, templateId) {
  closeModal("household-entry-modal");
  const template = getHouseholdTemplate(templateId) || templatesForFamily(family)[0];
  if (!template || template.family !== family) return;
  const title = family === "income" ? "Einnahme erfassen" : "Ausgabe erfassen";
  const amountLabel = family === "income" ? "Einnahme" : "Ausgabe";
  const monthOptions = MONTH_NAMES.map((month, monthIndex) => `<option value="${monthIndex}" ${monthIndex === 11 ? "selected" : ""}>${month}</option>`).join("");
  const frequencyOptions = HOUSEHOLD_FREQUENCIES.map((entry) => `<option value="${entry.id}">${entry.label}</option>`).join("");
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="household-entry-modal" data-household-family="${family}"><section class="modal-card compact-modal household-entry-modal" role="dialog" aria-modal="true" aria-labelledby="household-entry-title"><div class="panel-heading"><div><p class="eyebrow">Schnellerfassung · ${escapeHtml(template.category)}</p><h2 id="household-entry-title">${title}</h2><p class="panel-lead">Einmal eingeben – der Betrag ist sofort im Haushalt, Cashflow und Zukunftsplaner wirksam.</p></div><button class="icon-button modal-close" data-action="household-entry-cancel" aria-label="Schließen">×</button></div><div class="household-quick-form"><label>Haushaltsposition<select id="household-quick-template">${householdTemplateOptions(family, template.id)}</select></label><label>${amountLabel}<span class="field-with-unit"><input id="household-quick-amount" type="number" min="0" step="10" value="0" inputmode="decimal" aria-describedby="household-quick-amount-help"><span>€</span></span><small id="household-quick-amount-help">Betrag je gewähltem Rhythmus</small></label><label>Rhythmus<select id="household-quick-frequency">${frequencyOptions}</select></label><div class="household-quick-period"><label>Von<select id="household-quick-start">${MONTH_NAMES.map((month, monthIndex) => `<option value="${monthIndex}">${month}</option>`).join("")}</select></label><label>Bis<select id="household-quick-end">${monthOptions}</select></label></div><label>Notiz <small>optional</small><input id="household-quick-comment" placeholder="z. B. fiktiver Haushaltswert"></label><div class="household-quick-summary" id="household-quick-summary"></div><div class="validation-message" id="household-quick-error" aria-live="polite"></div></div><div class="modal-actions"><button class="secondary" data-action="household-entry-cancel">Abbrechen</button><button data-action="household-entry-save">Sofort übernehmen</button></div></section></div>`);
  updateHouseholdQuickSchedule();
  document.getElementById("household-quick-amount")?.focus();
}

function updateHouseholdQuickSchedule() {
  const frequency = document.getElementById("household-quick-frequency")?.value || "monthly";
  const startSelect = document.getElementById("household-quick-start");
  const endSelect = document.getElementById("household-quick-end");
  if (!startSelect || !endSelect) return;
  const startMonth = Number(startSelect.value || 0);
  if (Number(endSelect.value) < startMonth) endSelect.value = String(startMonth);
  const singleMonth = frequency === "oneTime" || frequency === "yearly";
  endSelect.disabled = singleMonth;
  if (singleMonth) endSelect.value = String(startMonth);
  const schedule = householdScheduleLabel({ frequency, startMonth, endMonth: Number(endSelect.value) });
  const summary = document.getElementById("household-quick-summary");
  if (summary) summary.innerHTML = `<strong>${escapeHtml(schedule)}</strong><span>Wird sofort in alle Berechnungen und Auswertungen übernommen.</span>`;
}

function saveHouseholdEntryModal() {
  const modal = document.getElementById("household-entry-modal");
  const family = modal?.dataset.householdFamily;
  const template = getHouseholdTemplate(document.getElementById("household-quick-template")?.value);
  const amountInput = document.getElementById("household-quick-amount");
  const amount = parseNumber(amountInput?.value);
  const error = document.getElementById("household-quick-error");
  if (!template || template.family !== family) return;
  if (amount <= 0) {
    if (error) error.textContent = "Bitte einen Betrag größer als 0 € eingeben.";
    amountInput?.focus();
    return;
  }
  const frequency = document.getElementById("household-quick-frequency")?.value || "monthly";
  const startMonth = Number(document.getElementById("household-quick-start")?.value || 0);
  const selectedEndMonth = Number(document.getElementById("household-quick-end")?.value || 11);
  const endMonth = ["oneTime", "yearly"].includes(frequency) ? startMonth : Math.max(startMonth, selectedEndMonth);
  const monthly = createScheduledMonthlyValues(amount, frequency, startMonth, endMonth);
  rememberHistory();
  currentPlan.incomeExpense.lines.push(createHouseholdLine(template.id, amount, { comment: document.getElementById("household-quick-comment")?.value || "", monthly, frequency, startMonth, endMonth }));
  closeModal("household-entry-modal");
  statusMessage = `${family === "income" ? "Einnahme" : "Ausgabe"} „${template.label}“ hinzugefügt`;
  renderAll();
}

function householdSectionSetting(section) {
  const settings = currentPlan.incomeExpense.sectionSettings?.[section] || {};
  return { label: settings.label || section, hidden: settings.hidden === true, order: Number.isFinite(Number(settings.order)) ? Number(settings.order) : 999 };
}

function actualCashflow() {
  return calculateCashflow({
    ...currentPlan,
    riskContracts: [],
    incomeExpense: {
      ...currentPlan.incomeExpense,
      lines: currentPlan.incomeExpense.lines.map((line) => ({ ...line, monthly: householdLineSeries(line, "actual"), share: 1 }))
    }
  });
}

function householdComparisonChart(entries, showActual = false) {
  const width = 780;
  const height = 250;
  const padding = { top: 18, right: 22, bottom: 36, left: 68 };
  const values = entries.flatMap((entry) => showActual ? [Number(entry.planBalance || 0), Number(entry.actualBalance || 0)] : [Number(entry.planBalance || 0)]);
  const minimum = Math.min(0, ...values);
  const maximum = Math.max(1, ...values);
  const range = Math.max(maximum - minimum, 1);
  const x = (index) => padding.left + (index / Math.max(entries.length - 1, 1)) * (width - padding.left - padding.right);
  const y = (value) => padding.top + ((maximum - Number(value || 0)) / range) * (height - padding.top - padding.bottom);
  const zeroY = y(0);
  const planPoints = entries.map((entry, index) => `${x(index)},${y(entry.planBalance)}`).join(" ");
  const actualPoints = showActual ? entries.map((entry, index) => `${x(index)},${y(entry.actualBalance)}`).join(" ") : "";
  const gridValues = [maximum, maximum / 2, 0, minimum / 2, minimum].filter((value, index, all) => all.findIndex((candidate) => Math.abs(candidate - value) < 0.01) === index);
  const grid = gridValues.map((value) => `<line x1="${padding.left}" y1="${y(value)}" x2="${width - padding.right}" y2="${y(value)}" class="chart-grid-line"></line><text x="${padding.left - 10}" y="${y(value) + 4}" text-anchor="end" class="chart-axis-label">${chartValueLabel(value)}</text>`).join("");
  const labels = entries.map((entry, index) => `<text x="${x(index)}" y="${height - 11}" text-anchor="middle" class="chart-axis-label">${entry.month.slice(0, 3)}</text>`).join("");
  const planDots = entries.map((entry, index) => `<circle cx="${x(index)}" cy="${y(entry.planBalance)}" r="3.5" class="household-plan-point"><title>${entry.month} erfasst · ${escapeHtml(formatEuro(entry.planBalance, true))}</title></circle>`).join("");
  const actualLine = showActual ? `<polyline points="${actualPoints}" class="household-actual-line"></polyline>` : "";
  const actualDots = showActual ? entries.map((entry, index) => `<circle cx="${x(index)}" cy="${y(entry.actualBalance)}" r="3.5" class="household-actual-point"><title>${entry.month} abweichend · ${escapeHtml(formatEuro(entry.actualBalance, true))}</title></circle>`).join("") : "";
  const actualLegend = showActual ? `<span><i class="legend-swatch household-actual"></i>Abweichend erfasst</span>` : "";
  return `<svg class="household-comparison-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Erfasster Cashflow über zwölf Monate">${grid}<line x1="${padding.left}" y1="${zeroY}" x2="${width - padding.right}" y2="${zeroY}" class="chart-zero-line"></line><polyline points="${planPoints}" class="household-plan-line"></polyline>${actualLine}${planDots}${actualDots}${labels}</svg><div class="dashboard-chart-legend"><span><i class="legend-swatch household-plan"></i>Erfasster Cashflow</span>${actualLegend}</div>`;
}

function renderHouseholdStarterAreas(actualView) {
  const container = document.getElementById("household-starter-areas");
  if (!container) return;
  const automaticInsurancePlan = Number(currentResult.cashflow.annual.insuranceExpense || 0);
  const automaticInsuranceActual = Number(actualView.annual.insuranceExpense || 0);
  const groups = [["income", "Einnahmen"], ["expense", "Ausgaben"]];
  const fallbackGroups = {
    "income-work": ["Arbeit & Beruf", "Gehalt", "Sonderzahlungen", "Selbstständigkeit"],
    "income-family": ["Staatliche Leistungen"],
    "income-capital": ["Vermietung", "Kapitalerträge", "Beteiligungen"],
    "income-pension": ["Renten & Pensionen"],
    "expense-housing": ["Wohnen"],
    "expense-living": ["Lebenshaltung"],
    "expense-mobility": ["Mobilität"],
    "expense-insurance": ["Versicherungen"],
    "expense-family": ["Familie"],
    "expense-leisure": ["Freizeit", "Abonnements"]
  };
  container.innerHTML = groups.map(([family, title]) => {
    const cards = HOUSEHOLD_STARTER_AREAS.filter((area) => area.family === family).map((area) => {
      const templateIds = new Set(area.templateIds || [area.templateId]);
      const matchingGroups = new Set(fallbackGroups[area.id] || []);
      const matchingLines = currentPlan.incomeExpense.lines.filter((line) => templateIds.has(line.householdTemplateId) || matchingGroups.has(line.group));
      let plan = matchingLines.reduce((total, line) => total + lineTotal(line, "plan"), 0);
      let actual = matchingLines.reduce((total, line) => total + lineTotal(line, "actual"), 0);
      if (area.id === "expense-insurance") {
        plan += automaticInsurancePlan;
        actual += automaticInsuranceActual;
      }
      const monthlyPlan = roundMoney(plan / 12);
      const populated = plan !== 0 || actual !== 0;
      return `<button class="household-area-card ${family} ${populated ? "populated" : "empty"}" data-select-household-template="${area.templateId}" data-household-family="${family}"><span class="household-area-icon" aria-hidden="true">${escapeHtml(area.icon)}</span><span class="household-area-copy"><strong>${escapeHtml(area.label)}</strong><small>${populated ? `${formatEuro(monthlyPlan)} / Monat erfasst` : "Noch nicht befüllt"}</small></span><span class="household-area-action">${populated ? "Ergänzen" : "Anlegen"}</span></button>`;
    }).join("");
    return `<section class="household-area-group"><div class="household-area-group-heading"><strong>${title}</strong><span>${family === "income" ? "Geldzuflüsse" : "Haushaltsbereiche"}</span></div><div class="household-area-grid">${cards}</div></section>`;
  }).join("");
}

function renderHouseholdQuickLines() {
  const container = document.getElementById("household-quick-lines");
  if (!container) return;
  const lines = [...currentPlan.incomeExpense.lines].sort((first, second) => {
    const familyOrder = householdFamilyForKind(first.kind) === householdFamilyForKind(second.kind) ? 0 : householdFamilyForKind(first.kind) === "income" ? -1 : 1;
    return familyOrder || String(first.label || "").localeCompare(String(second.label || ""), "de");
  });
  if (!lines.length) {
    container.innerHTML = `<div class="empty-state"><strong>Noch keine Position erfasst</strong><p>Wähle oben einen Bereich aus und gib den Betrag einmalig ein.</p></div>`;
    return;
  }
  container.innerHTML = lines.map((line) => {
    const family = householdFamilyForKind(line.kind);
    const schedule = normalizeHouseholdSchedule(line);
    const isCustom = schedule.frequency === "custom";
    const template = getHouseholdTemplate(line.householdTemplateId);
    const category = template?.group || line.group || line.section || "Sonstiges";
    const frequencyOptions = [...(isCustom ? [{ id: "custom", label: "Individuell" }] : []), ...HOUSEHOLD_FREQUENCIES].map((entry) => `<option value="${entry.id}" ${entry.id === schedule.frequency ? "selected" : ""}>${entry.label}</option>`).join("");
    const amountControl = isCustom
      ? `<button class="secondary household-quick-custom" data-edit-income-schedule="${line.id}">Monate bearbeiten</button>`
      : `<label class="household-quick-amount"><span>Betrag</span><span class="field-with-unit"><input data-income-id="${line.id}" data-income-field="quickAmount" type="number" min="0" step="10" value="${householdScheduleAmount(line)}" inputmode="decimal" aria-label="Betrag für ${escapeHtml(line.label)}"><span>€</span></span></label>`;
    const deviationBadge = householdActualMode(line) === "manual" ? `<span class="household-deviation-badge">Abweichung aktiv</span>` : "";
    return `<article class="household-quick-line ${family}"><span class="household-quick-line-icon" aria-hidden="true">${family === "income" ? "+" : "−"}</span><div class="household-quick-line-copy"><strong>${escapeHtml(line.label)}</strong><small>${escapeHtml(category)} · ${escapeHtml(householdScheduleLabel(line))}</small>${deviationBadge}</div>${amountControl}<label class="household-quick-frequency"><span>Rhythmus</span><select data-income-id="${line.id}" data-income-field="quickFrequency" aria-label="Rhythmus für ${escapeHtml(line.label)}">${frequencyOptions}</select></label><div class="household-quick-line-actions"><button class="secondary" data-edit-income-schedule="${line.id}">Details</button><button class="icon-button danger-quiet" data-remove-income="${line.id}" title="Position löschen" aria-label="${escapeHtml(line.label)} löschen">×</button></div></article>`;
  }).join("");
}

function renderSavingsAllocation() {
  const container = document.getElementById("household-savings-allocation");
  if (!container) return;
  const allocation = analyzeSavingsAllocation(currentPlan.incomeExpense.lines);
  const annualNetIncome = Number(currentResult.cashflow.annual.netIncome || 0);
  container.innerHTML = allocation.horizons.map((horizon) => {
    const incomeShare = annualNetIncome ? roundMoney((horizon.plan / annualNetIncome) * 100) : 0;
    const templateId = { short: "savings-liquidity", medium: "savings-securities", long: "savings-pension" }[horizon.id];
    const categoryList = horizon.categories.length ? horizon.categories.map((category) => `<span>${escapeHtml(category.label)} <b>${formatEuro(category.value / 12)}</b></span>`).join("") : `<span class="empty-category">Noch keine Sparposition</span>`;
    return `<article class="savings-horizon-card ${horizon.id}"><div class="savings-horizon-heading"><span class="savings-horizon-icon">${horizon.icon}</span><div><strong>${horizon.label}</strong><small>${escapeHtml(horizon.description)}</small></div><b>${formatEuro(horizon.plan / 12)}</b></div><div class="savings-horizon-track" role="progressbar" aria-label="Anteil ${horizon.label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${horizon.shareOfPlan}"><i style="width:${Math.min(100, horizon.shareOfPlan)}%"></i></div><div class="savings-horizon-metrics"><span><b>${formatPercent(horizon.shareOfPlan)}</b> der Sparrate</span><span><b>${formatPercent(incomeShare)}</b> der Nettoeinnahmen</span></div><div class="savings-horizon-categories">${categoryList}</div><button class="secondary savings-horizon-add" data-select-household-template="${templateId}" data-household-family="expense">+ Sparposition</button></article>`;
  }).join("");
  setText("household-savings-total", formatEuro(allocation.planTotal / 12));
  setText("household-savings-income-rate", formatPercent(annualNetIncome ? (allocation.planTotal / annualNetIncome) * 100 : 0));
}

function renderInsuranceOverview() {
  const container = document.getElementById("household-insurance-overview");
  if (!container) return;
  const manualInsuranceLines = currentPlan.incomeExpense.lines.filter((line) => {
    const template = getHouseholdTemplate(line.householdTemplateId);
    return line.group === "Versicherungen" || template?.group === "Versicherungen" || template?.id.includes("insurance");
  });
  const manualAnnual = roundMoney(manualInsuranceLines.reduce((total, line) => total + lineTotal(line, "plan"), 0));
  const automaticAnnual = Number(currentResult.cashflow.annual.insuranceExpense || 0);
  const totalAnnual = roundMoney(manualAnnual + automaticAnnual);
  const incomeRate = Number(currentResult.cashflow.annual.netIncome || 0) ? roundMoney((totalAnnual / currentResult.cashflow.annual.netIncome) * 100) : 0;
  const rateWidth = Math.min(100, incomeRate);
  container.innerHTML = `<div class="insurance-household-summary"><div class="insurance-household-icon" aria-hidden="true">✓</div><div><span>Versicherungen gesamt</span><strong>${formatEuro(totalAnnual / 12)} / Monat</strong><small>${formatPercent(incomeRate)} der Nettoeinnahmen</small></div><button class="secondary" data-tab="risk">Absicherung pflegen</button></div><div class="insurance-income-track" role="progressbar" aria-label="Versicherungsanteil an den Nettoeinnahmen" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${incomeRate}"><i style="width:${rateWidth}%"></i></div><div class="insurance-household-details"><div><span>Aus Absicherung übernommen</span><b>${formatEuro(automaticAnnual / 12)}</b><small>${currentResult.risk.activeContractCount} aktive Verträge</small></div><div><span>Weitere Haushaltsversicherungen</span><b>${formatEuro(manualAnnual / 12)}</b><small>${manualInsuranceLines.length} manuelle Positionen</small></div><div><span>Jahresbelastung</span><b>${formatEuro(totalAnnual)}</b><small>planwirksam im Cashflow</small></div></div>`;
}

function renderHouseholdOverview() {
  const actualView = actualCashflow();
  const hasManualActual = currentPlan.incomeExpense.lines.some((line) => householdActualMode(line) === "manual");
  const analysis = analyzeHousehold(currentPlan.incomeExpense.lines, {
    insurancePlanMonthly: currentResult.cashflow.monthly.map((entry) => entry.insuranceExpense || 0),
    insuranceActualMonthly: actualView.monthly.map((entry) => entry.insuranceExpense || 0),
    taxPlanMonthly: currentResult.cashflow.monthly.map((entry) => entry.taxReserve || 0),
    taxActualMonthly: actualView.monthly.map((entry) => entry.taxReserve || 0)
  });
  setText("household-plan-income", formatEuro(analysis.annual.planIncome / 12));
  setText("household-plan-expense", formatEuro(analysis.annual.planExpense / 12));
  setText("household-plan-balance", formatEuro(analysis.annual.planBalance / 12, true));
  document.getElementById("household-monthly-chart").innerHTML = householdComparisonChart(analysis.monthly, hasManualActual);
  const expenseCategories = analysis.categories.filter((entry) => entry.family === "expense" && (entry.plan !== 0 || entry.actual !== 0));
  const maximum = Math.max(1, ...expenseCategories.flatMap((entry) => hasManualActual ? [entry.plan, entry.actual] : [entry.plan]));
  document.getElementById("household-category-breakdown").innerHTML = expenseCategories.map((entry) => {
    const planWidth = Math.max(0, Math.min(100, (entry.plan / maximum) * 100));
    if (!hasManualActual) {
      const categoryShare = analysis.annual.planExpense ? roundMoney((entry.plan / analysis.annual.planExpense) * 100) : 0;
      const automaticBadge = entry.automatic ? `<small class="automatic-badge">${escapeHtml(entry.automaticLabel || "automatisch")}</small>` : "";
      return `<article class="household-budget-row within-budget"><div class="household-budget-heading"><strong>${escapeHtml(entry.category)} ${automaticBadge}</strong><span>${formatPercent(categoryShare)}</span></div><div class="household-budget-track"><i class="actual" style="width:${planWidth}%"></i></div><div class="household-budget-values"><span>${formatEuro(entry.plan / 12)} / Monat</span><b>${formatEuro(entry.plan)} / Jahr</b></div></article>`;
    }
    const actualWidth = Math.max(0, Math.min(100, (entry.actual / maximum) * 100));
    const overBudget = entry.actual > entry.plan;
    const remainingLabel = entry.remaining >= 0 ? `${formatEuro(entry.remaining / 12)} frei / Monat` : `${formatEuro(Math.abs(entry.remaining) / 12)} darüber / Monat`;
    const automaticBadge = entry.automatic ? `<small class="automatic-badge">${escapeHtml(entry.automaticLabel || "automatisch")}</small>` : "";
    return `<article class="household-budget-row ${overBudget ? "over-budget" : "within-budget"}"><div class="household-budget-heading"><strong>${escapeHtml(entry.category)} ${automaticBadge}</strong><span>${roundMoney(entry.usageRate)} %</span></div><div class="household-budget-track"><i class="plan" style="width:${planWidth}%"></i><i class="actual" style="width:${actualWidth}%"></i></div><div class="household-budget-values"><span>Eingabe ${formatEuro(entry.plan / 12)} / Monat</span><span>Abweichend ${formatEuro(entry.actual / 12)} / Monat</span><b>${remainingLabel}</b></div></article>`;
  }).join("") || `<div class="empty-state"><strong>Noch keine Ausgabenkategorien</strong><p>Wähle oben einen vorbereiteten Haushaltsbereich aus.</p></div>`;
  renderHouseholdStarterAreas(actualView);
  renderHouseholdQuickLines();
  renderSavingsAllocation();
  renderInsuranceOverview();
}

function renderIncomeTable() {
  renderHouseholdOverview();
  const showZero = currentPlan.uiSettings.showZero !== false;
  const showShares = currentPlan.uiSettings.showShares !== false;
  const valueMode = currentPlan.uiSettings.incomeValueMode === "actual" ? "actual" : "plan";
  const columnCount = 18 + (showShares ? 1 : 0);
  document.querySelectorAll("[data-income-mode]").forEach((button) => button.classList.toggle("active", button.dataset.incomeMode === valueMode));
  document.getElementById("income-value-mode-note").textContent = valueMode === "actual" ? "Optional: Nur hier abweichende Monatswerte eintragen. Ohne Abweichung gelten automatisch die erfassten Beträge." : "Jede Änderung ist sofort in Cashflow, FID und Zukunftsplaner wirksam.";
  document.getElementById("income-header").innerHTML = `<th>Position / Rhythmus</th><th>Art</th><th>Kategorie / Ziel</th>${MONTH_NAMES.map((month) => `<th>${month.slice(0, 3)}</th>`).join("")}${showShares ? "<th>Rechenanteil</th>" : ""}<th>${valueMode === "actual" ? "Jahr abweichend" : "Jahr"}</th><th>Notiz</th><th>Aktionen</th>`;
  const visibleLines = currentPlan.incomeExpense.lines.filter((line) => {
    const section = line.section || typeLabels[line.kind] || "Sonstiges";
    if (householdSectionSetting(section).hidden) return false;
    if (showZero) return true;
    return lineTotal(line, valueMode) !== 0 || (valueMode === "actual" && lineTotal(line, "plan") !== 0);
  });
  const sections = new Map();
  visibleLines.forEach((line) => {
    const section = line.section || typeLabels[line.kind] || "Sonstiges";
    const group = line.group || "Sonstiges";
    if (!sections.has(section)) sections.set(section, new Map());
    if (!sections.get(section).has(group)) sections.get(section).set(group, []);
    sections.get(section).get(group).push(line);
  });
  const renderLine = (line) => {
    const family = householdFamilyForKind(line.kind);
    const kindOptions = incomeKinds.filter((kind) => householdFamilyForKind(kind) === family).map((kind) => `<option value="${kind}" ${line.kind === kind ? "selected" : ""}>${typeLabels[kind]}</option>`).join("");
    const categoryOptions = householdTemplateOptions(family, line.householdTemplateId, true);
    const savingsHorizon = savingsHorizonForLine(line);
    const savingsHorizonOptions = line.kind === "savings" ? `<select class="savings-horizon-select" data-income-id="${line.id}" data-income-field="savingsHorizon" aria-label="Sparhorizont für ${escapeHtml(line.label)}">${SAVINGS_HORIZONS.map((horizon) => `<option value="${horizon.id}" ${horizon.id === savingsHorizon ? "selected" : ""}>${horizon.label}</option>`).join("")}</select>` : "";
    const values = valueMode === "actual" && householdActualMode(line) === "manual" ? line.actualMonthly : line.monthly;
    const monthInputs = values.map((value, monthIndex) => `<td><input data-income-id="${line.id}" data-income-field="month" data-income-value-mode="${valueMode}" data-month-index="${monthIndex}" type="number" step="10" value="${value}" aria-label="${MONTH_NAMES[monthIndex]} ${valueMode === "actual" ? "abweichend" : "erfasst"} für ${escapeHtml(line.label)}"></td>`).join("");
    const shareCell = showShares ? `<td><input data-income-id="${line.id}" data-income-field="share" type="number" min="0" max="100" step="1" value="${roundMoney((line.share == null ? 1 : line.share) * 100)}" aria-label="Anteil in Prozent"></td>` : "";
    const resetDeviation = householdActualMode(line) === "manual" ? `<button class="secondary" data-reset-income-actual="${line.id}" title="Abweichende Werte entfernen">Abweichung löschen</button>` : "";
    return `<tr data-income-row="${line.id}"><td><div class="income-line-primary"><input data-income-id="${line.id}" data-income-field="label" value="${escapeHtml(line.label)}"><small>${escapeHtml(householdScheduleLabel(line))}</small></div></td><td><select data-income-id="${line.id}" data-income-field="kind">${kindOptions}</select></td><td><div class="income-category-stack"><select class="household-category-select" data-income-id="${line.id}" data-income-field="householdTemplateId" aria-label="Haushaltskategorie für ${escapeHtml(line.label)}">${categoryOptions}</select>${savingsHorizonOptions}</div></td>${monthInputs}${shareCell}<td class="sum-cell">${formatEuro(lineTotal(line, valueMode))}</td><td><input data-income-id="${line.id}" data-income-field="comment" value="${escapeHtml(line.comment)}" placeholder="Notiz"></td><td><div class="row-actions"><button class="secondary" data-edit-income-schedule="${line.id}" title="Buchungsrhythmus bearbeiten">Rhythmus</button>${resetDeviation}<button class="drag-handle" draggable="true" data-drag-income="${line.id}" title="Zeile verschieben">⠿</button><button class="icon-button" data-duplicate-income="${line.id}" title="Position duplizieren">⧉</button><button class="icon-button danger-quiet" data-remove-income="${line.id}" title="Position löschen">×</button></div></td></tr>`;
  };
  let rows = "";
  const sortedSections = [...sections].sort(([firstSection], [secondSection]) => householdSectionSetting(firstSection).order - householdSectionSetting(secondSection).order);
  for (const [section, groups] of sortedSections) {
    rows += `<tr class="income-section-row"><th colspan="${columnCount}">${escapeHtml(householdSectionSetting(section).label)}</th></tr>`;
    for (const [group, lines] of groups) {
      const key = `${section}::${group}`;
      const collapsed = collapsedIncomeGroups.has(key);
      const subtotal = roundMoney(lines.reduce((total, line) => total + lineTotal(line, valueMode), 0));
      rows += `<tr class="income-group-row"><th colspan="${columnCount}"><button class="group-toggle" data-toggle-income-group="${escapeHtml(key)}" aria-expanded="${!collapsed}">${collapsed ? "▶" : "▼"}</button>${escapeHtml(group)} <small>(${lines.length}) · ${formatEuro(subtotal)}</small></th></tr>`;
      if (!collapsed) rows += lines.map(renderLine).join("");
      const groupMonthly = MONTH_NAMES.map((_, monthIndex) => roundMoney(lines.reduce((total, line) => total + householdLineSeries(line, valueMode)[monthIndex], 0)));
      rows += `<tr class="income-subtotal-row"><th colspan="3">Σ ${escapeHtml(group)}</th>${groupMonthly.map((value) => `<td>${formatEuro(value)}</td>`).join("")}${showShares ? "<td></td>" : ""}<td class="sum-cell">${formatEuro(subtotal)}</td><td colspan="2"></td></tr>`;
    }
  }
  document.getElementById("income-body").innerHTML = rows || `<tr><td colspan="${columnCount}">Keine sichtbaren Positionen mit Werten erfasst</td></tr>`;
  const cashflowView = valueMode === "actual" ? actualCashflow() : currentResult.cashflow;
  document.getElementById("income-total-body").innerHTML = `<th colspan="3">${valueMode === "actual" ? "Abweichender Cashflow" : "Erfasster Cashflow"}</th>${MONTH_NAMES.map((_, index) => `<td>${formatEuro(cashflowView.monthly[index].cashflow)}</td>`).join("")}${showShares ? "<td></td>" : ""}<td colspan="3"><strong>${formatEuro(cashflowView.annual.cashflow)}</strong></td>`;
  setText("income-annual-cashflow", formatEuro(currentResult.cashflow.annual.cashflow));
  setText("income-tax-reserve", formatEuro(currentResult.cashflow.annual.taxReserve));
  setText("income-net-income", formatEuro(currentResult.cashflow.annual.netIncome));
  setText("income-average", formatEuro(currentResult.cashflow.averageCashflow));
  setText("income-tax-source", { manual: "Manueller Exportwert", rate: "Prozentuale Näherung", none: "Nicht angesetzt" }[currentResult.cashflow.monthly[0]?.taxReserveSource] || "Nicht angesetzt");
  document.getElementById("tax-rate").value = roundMoney(Number(currentPlan.incomeExpense.taxRate || 0) * 100);
  document.getElementById("monthly-depreciation").value = currentPlan.incomeExpense.monthlyDepreciation || 0;
  document.getElementById("income-hint").hidden = currentPlan.uiSettings.showHints === false;
}

function renderAssetTable() {
  renderAssetOverview();
  document.querySelector('[data-panel="assets"] section.panel:first-child thead tr').innerHTML = "<th>Bezeichnung</th><th>Typ</th><th>Aktueller Wert</th><th>Kaufpreis</th><th>Sparrate mtl.</th><th>Netto-CF mtl.</th><th>Kosten mtl.</th><th>Ind. Rendite %</th><th>Forecast</th><th>Aktionen</th>";
  const rows = currentPlan.assets.map((asset) => {
    const options = assetTypes.map((type) => `<option value="${type}" ${asset.type === type ? "selected" : ""}>${assetLabels[type]}</option>`).join("");
    return `<tr><td><input data-asset-id="${asset.id}" data-asset-field="label" value="${escapeHtml(asset.label)}"></td><td><select data-asset-id="${asset.id}" data-asset-field="type">${options}</select></td><td><input data-asset-id="${asset.id}" data-asset-field="currentValue" type="number" step="100" value="${asset.currentValue}"></td><td><input data-asset-id="${asset.id}" data-asset-field="purchasePrice" type="number" step="100" value="${asset.purchasePrice || 0}"></td><td><input data-asset-id="${asset.id}" data-asset-field="monthlyContribution" type="number" min="0" step="10" value="${asset.monthlyContribution ?? ""}" placeholder="aus Haushalt"></td><td><input data-asset-id="${asset.id}" data-asset-field="monthlyCashflow" type="number" step="10" value="${asset.monthlyCashflow || 0}"></td><td><input data-asset-id="${asset.id}" data-asset-field="operatingCosts" type="number" step="10" value="${asset.operatingCosts || 0}"></td><td><input data-asset-id="${asset.id}" data-asset-field="annualYield" type="number" step="0.1" value="${roundMoney(Number(asset.annualYield || 0) * 100)}" title="Wirkt nur bei aktivierter individueller Rendite"></td><td><input data-asset-id="${asset.id}" data-asset-field="isForecastRelevant" type="checkbox" ${asset.isForecastRelevant !== false ? "checked" : ""}></td><td><div class="row-actions"><button class="secondary" data-edit-asset="${asset.id}">Details</button><button class="icon-button danger-quiet" data-remove-asset="${asset.id}" title="Vermögen löschen">×</button></div></td></tr>`;
  }).join("");
  document.getElementById("assets-editor-body").innerHTML = rows || `<tr><td colspan="10">Noch keine Vermögenswerte erfasst</td></tr>`;
}

function renderLoanTable() {
  document.querySelector('[data-panel="assets"] section.panel:nth-child(2) thead tr').innerHTML = "<th>Bezeichnung</th><th>Bank</th><th>Restschuld</th><th>Modell</th><th>Zins %</th><th>Tilgung %</th><th>Rate</th><th>Ende</th><th>Aktionen</th>";
  const rows = currentPlan.liabilities.map((loan) => {
    const schedule = currentResult.loanSchedules.find((entry) => entry.loanId === loan.id);
    const payment = schedule?.schedule[0]?.payment || 0;
    const modeOptions = [["declining-rate", "Fallende Rate"], ["annuity", "Annuität"], ["fixed-principal", "Feste Tilgung"], ["interest-only", "Endfällig"]].map(([value, label]) => `<option value="${value}" ${loan.repaymentMode === value ? "selected" : ""}>${label}</option>`).join("");
    return `<tr><td><input data-loan-id="${loan.id}" data-loan-field="label" value="${escapeHtml(loan.label)}"></td><td><input data-loan-id="${loan.id}" data-loan-field="bank" value="${escapeHtml(loan.bank)}"></td><td><input data-loan-id="${loan.id}" data-loan-field="remainingBalance" type="number" step="100" value="${loan.remainingBalance}"></td><td><select data-loan-id="${loan.id}" data-loan-field="repaymentMode">${modeOptions}</select></td><td><input data-loan-id="${loan.id}" data-loan-field="interestRate" type="number" step="0.1" value="${roundMoney(Number(loan.interestRate || 0) * 100)}"></td><td><input data-loan-id="${loan.id}" data-loan-field="repaymentRate" type="number" step="0.1" value="${roundMoney(Number(loan.repaymentRate || 0) * 100)}"></td><td>${formatEuro(payment)}</td><td><input data-loan-id="${loan.id}" data-loan-field="endDate" type="date" value="${escapeHtml(loan.endDate)}"></td><td><div class="row-actions"><button class="secondary" data-edit-loan="${loan.id}">Details</button><button class="icon-button danger-quiet" data-remove-loan="${loan.id}" title="Kredit löschen">×</button></div></td></tr>`;
  }).join("");
  document.getElementById("loans-editor-body").innerHTML = rows || `<tr><td colspan="9">Noch keine Kredite erfasst</td></tr>`;
}

function renderAssetOverview() {
  const panel = document.querySelector('[data-panel="assets"]');
  const stack = panel?.querySelector(".asset-credit-stack");
  if (!panel || !stack) return;
  if (!document.getElementById("assets-overview")) {
    stack.insertAdjacentHTML("beforebegin", `<section class="panel module-overview" id="assets-overview"><div class="panel-heading"><div><p class="eyebrow">Auf einen Blick</p><h2>Vermögensbilanz</h2><p class="panel-lead">Vermögenswerte rechts, Kredite links und das daraus resultierende Nettovermögen.</p></div><button class="secondary" data-tab="analysis">Analyse öffnen</button></div><div class="module-kpi-strip" id="assets-overview-kpis"></div><div id="assets-balance-chart"></div></section>`);
  }
  const liabilities = Math.abs(Number(currentResult.balance.liabilities || 0));
  const monthlyAssetCashflow = roundMoney(currentPlan.assets.reduce((total, asset) => total + Number(asset.monthlyCashflow || 0) - Number(asset.operatingCosts || 0), 0));
  const activeAssetTypes = Object.values(currentResult.balance.byType).filter((value) => Number(value || 0) > 0).length;
  document.getElementById("assets-overview-kpis").innerHTML = `<div><span>Bruttovermögen</span><strong>${formatEuro(currentResult.balance.grossAssets)}</strong></div><div class="debt"><span>Kredite</span><strong>${formatEuro(-liabilities, true)}</strong></div><div class="equity"><span>Nettovermögen</span><strong>${formatEuro(currentResult.balance.netWorth, true)}</strong></div><div><span>Vermögens-CF monatlich</span><strong class="${monthlyAssetCashflow < 0 ? "negative-value" : "positive-value"}">${formatEuro(monthlyAssetCashflow, true)}</strong><small>${activeAssetTypes} aktive Anlageklasse${activeAssetTypes === 1 ? "" : "n"}</small></div>`;
  document.getElementById("assets-balance-chart").innerHTML = signedBarChart([
    { label: "Vermögenswerte", value: currentResult.balance.grossAssets, tone: "asset" },
    { label: "Kredite", value: -liabilities },
    { label: "Nettovermögen", value: currentResult.balance.netWorth, tone: "equity" }
  ], { ariaLabel: "Vermögenswerte, Kredite und Nettovermögen auf einer Nulllinie" });
}

function renderLiquidity() {
  setText("liquidity-module-total", formatEuro(currentResult.liquidity.liquidityTotal));
  setText("liquidity-share", formatPercent(currentResult.liquidity.liquidityShare));
  setText("liquidity-credit-total", formatEuro(currentResult.liquidity.creditTotal));
  setText("liquidity-free-cashflow", formatEuro(currentResult.liquidity.freeMonthlyCashflow));
  setText("liquidity-credit-payment", formatEuro(currentResult.liquidity.monthlyCreditPayment));
  setText("liquidity-credit-rate", formatPercent(currentResult.liquidity.creditPaymentRate));
  const closingBalances = currentResult.loanSchedules.map((entry) => entry.schedule[11]?.closingBalance ?? entry.schedule.at(-1)?.closingBalance ?? 0);
  const closingBalanceAfterYear = closingBalances.reduce((total, value) => total + Number(value || 0), 0);
  setText("liquidity-credit-after-year", formatEuro(closingBalanceAfterYear));
  setText("liquidity-interest-year", formatEuro(currentResult.loanSchedules.reduce((total, entry) => total + entry.schedule.slice(0, 12).reduce((sum, row) => sum + Number(row.interest || 0), 0), 0)));
  const liquidityPanel = document.querySelector('[data-panel="liquidity"] section.panel');
  const liquidityCards = liquidityPanel?.querySelector(".card-grid.compact");
  if (liquidityCards && !document.getElementById("liquidity-overview")) liquidityCards.insertAdjacentHTML("afterend", `<div class="module-visual-grid" id="liquidity-overview"><section class="panel inset"><div class="compact-heading"><div><p class="eyebrow">Bilanz</p><h3>Liquidität und Kredite</h3></div></div><div id="liquidity-balance-chart"></div></section><section class="panel inset"><div class="compact-heading"><div><p class="eyebrow">Sicherheitspuffer</p><h3>Liquiditätsreserve</h3></div></div><div id="liquidity-reserve"></div></section></div>`);
  const creditTotal = Math.abs(Number(currentResult.liquidity.creditTotal || 0));
  const liquidityTotal = Number(currentResult.liquidity.liquidityTotal || 0);
  const privateMonthlyExpenses = Math.abs(Number(currentResult.cashflow.privateExpenses || currentResult.cashflow.monthly?.[0]?.privateExpense || 0));
  const reserveMonths = privateMonthlyExpenses > 0 ? liquidityTotal / privateMonthlyExpenses : 0;
  const reserveTarget = 3;
  const reserveProgress = privateMonthlyExpenses > 0 ? Math.min(100, (reserveMonths / reserveTarget) * 100) : 0;
  const debtReduction = Math.max(0, creditTotal - closingBalanceAfterYear);
  document.getElementById("liquidity-balance-chart").innerHTML = signedBarChart([
    { label: "Liquidität", value: liquidityTotal, tone: "asset" },
    { label: "Kredite", value: -creditTotal },
    { label: "Nettoreserve", value: liquidityTotal - creditTotal, tone: "equity" }
  ], { ariaLabel: "Liquidität und Kredite als positive und negative Bestände" });
  document.getElementById("liquidity-reserve").innerHTML = `<div class="reserve-hero"><strong>${privateMonthlyExpenses > 0 ? reserveMonths.toFixed(1).replace(".", ",") : "–"}</strong><span>Monate private Ausgaben</span></div><div class="goal-track" role="progressbar" aria-label="Liquiditätsreserve für drei Monatsausgaben" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(reserveProgress)}"><i style="width:${reserveProgress}%"></i><b style="left:${Math.min(100, reserveProgress)}%"></b></div><div class="reserve-details"><span>Zielwert <strong>${reserveTarget} Monate</strong></span><span>Tilgung 12 Monate <strong>${formatEuro(debtReduction)}</strong></span><span>Freier Cashflow <strong class="${currentResult.liquidity.freeMonthlyCashflow < 0 ? "negative-value" : "positive-value"}">${formatEuro(currentResult.liquidity.freeMonthlyCashflow, true)}</strong></span></div>`;
  document.getElementById("liquidity-assets-body").innerHTML = currentPlan.assets.filter((asset) => asset.type === "liquidity").map((asset) => `<tr><td>${escapeHtml(asset.label)}</td><td>${formatEuro(asset.currentValue)}</td><td>${formatEuro(asset.monthlyCashflow)}</td></tr>`).join("") || `<tr><td colspan="3">Keine Liquiditätspositionen erfasst</td></tr>`;
  const modeLabels = { "declining-rate": "Fallende Rate", annuity: "Annuität", "fixed-principal": "Feste Tilgung", "interest-only": "Endfällig" };
  document.getElementById("loan-overview-body").innerHTML = currentPlan.liabilities.map((loan) => {
    const schedule = currentResult.loanSchedules.find((entry) => entry.loanId === loan.id);
    const year = schedule?.schedule.slice(0, 12) || [];
    return `<tr><td><strong>${escapeHtml(loan.label)}</strong><small>${escapeHtml(loan.bank || "Ohne Bank")}</small></td><td>${modeLabels[schedule?.repaymentMode] || schedule?.repaymentMode}</td><td>${formatEuro(loan.remainingBalance)}</td><td>${formatEuro(year[0]?.payment || 0)}</td><td>${formatEuro(year.reduce((sum, row) => sum + Number(row.interest || 0), 0))}</td><td>${formatEuro(year.reduce((sum, row) => sum + Number(row.repayment || 0), 0))}</td><td>${formatEuro(year.at(-1)?.closingBalance || loan.remainingBalance)}</td><td><button class="secondary" data-edit-loan="${loan.id}">Tilgungsplan</button></td></tr>`;
  }).join("") || `<tr><td colspan="8">Keine Kredite erfasst</td></tr>`;
}

function summarizePropertyGroup(properties) {
  return properties.reduce((summary, asset) => ({
    value: roundMoney(summary.value + Number(asset.currentValue || 0)),
    loan: roundMoney(summary.loan + Number(asset.loanBalance || 0)),
    equity: roundMoney(summary.equity + Number(asset.equity || 0)),
    cashflow: roundMoney(summary.cashflow + Number(asset.effectiveCashflow || 0))
  }), { value: 0, loan: 0, equity: 0, cashflow: 0 });
}

function propertyValueDebtChart(properties) {
  const width = 820;
  const height = 300;
  const padding = { top: 22, right: 22, bottom: 68, left: 66 };
  const baseline = height - padding.bottom;
  const plotHeight = baseline - padding.top;
  const plotWidth = width - padding.left - padding.right;
  const rawMaximum = Math.max(...properties.map((asset) => Math.max(Number(asset.currentValue || 0), Number(asset.loanBalance || 0))), 1);
  const maximum = rawMaximum * 1.12;
  const y = (value) => padding.top + ((maximum - Math.max(0, Number(value || 0))) / maximum) * plotHeight;
  const ticks = [1, .75, .5, .25, 0].map((share) => maximum * share);
  const grid = ticks.map((value) => `<line x1="${padding.left}" y1="${y(value)}" x2="${width - padding.right}" y2="${y(value)}" class="property-grid-line"></line><text x="${padding.left - 10}" y="${y(value) + 4}" text-anchor="end" class="property-axis-label">${chartValueLabel(value)}</text>`).join("");
  const slotWidth = plotWidth / Math.max(properties.length, 1);
  const barWidth = Math.min(82, Math.max(34, slotWidth * .48));
  const bars = properties.map((asset, index) => {
    const currentValue = Math.max(0, Number(asset.currentValue || 0));
    const loanBalance = Math.max(0, Number(asset.loanBalance || 0));
    const x = padding.left + slotWidth * index + (slotWidth - barWidth) / 2;
    const center = x + barWidth / 2;
    const debtTop = y(loanBalance);
    const valueTop = y(currentValue);
    const normalDebtHeight = Math.max(0, baseline - y(Math.min(loanBalance, currentValue)));
    const equityHeight = Math.max(0, y(Math.min(loanBalance, currentValue)) - valueTop);
    const labelY = height - 36;
    if (loanBalance > currentValue) {
      return `<g class="property-value-column"><title>${escapeHtml(asset.label)} · Wert ${escapeHtml(formatEuro(currentValue, true))} · Darlehen ${escapeHtml(formatEuro(loanBalance, true))} · Unterdeckung ${escapeHtml(formatEuro(loanBalance - currentValue, true))}</title><rect x="${x}" y="${debtTop}" width="${barWidth}" height="${Math.max(0, baseline - debtTop)}" rx="5" class="property-debt-segment overfinanced"></rect><line x1="${x - 5}" y1="${valueTop}" x2="${x + barWidth + 5}" y2="${valueTop}" class="property-value-marker"></line><text x="${center}" y="${Math.max(padding.top + 13, debtTop - 7)}" text-anchor="middle" class="property-negative-label">−${chartValueLabel(loanBalance - currentValue)}</text><text x="${center}" y="${labelY}" text-anchor="end" transform="rotate(-28 ${center} ${labelY})" class="property-axis-label property-name-label">${escapeHtml(asset.label)}</text></g>`;
    }
    const debtLabel = normalDebtHeight > 25 ? `<text x="${center}" y="${baseline - normalDebtHeight / 2 + 4}" text-anchor="middle" class="property-segment-label">${chartValueLabel(loanBalance)}</text>` : "";
    const equityLabel = equityHeight > 25 ? `<text x="${center}" y="${valueTop + equityHeight / 2 + 4}" text-anchor="middle" class="property-segment-label dark">${chartValueLabel(currentValue - loanBalance)}</text>` : "";
    return `<g class="property-value-column"><title>${escapeHtml(asset.label)} · Wert ${escapeHtml(formatEuro(currentValue, true))} · Darlehen ${escapeHtml(formatEuro(loanBalance, true))} · Netto ${escapeHtml(formatEuro(currentValue - loanBalance, true))}</title><rect x="${x}" y="${baseline - normalDebtHeight}" width="${barWidth}" height="${normalDebtHeight}" rx="5" class="property-debt-segment"></rect><rect x="${x}" y="${valueTop}" width="${barWidth}" height="${equityHeight}" rx="5" class="property-equity-segment"></rect>${debtLabel}${equityLabel}<text x="${center}" y="${labelY}" text-anchor="end" transform="rotate(-28 ${center} ${labelY})" class="property-axis-label property-name-label">${escapeHtml(asset.label)}</text></g>`;
  }).join("");
  return `<svg class="property-svg-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Immobilienwert als Summe aus Darlehensstand und Nettovermögen">${grid}<line x1="${padding.left}" y1="${baseline}" x2="${width - padding.right}" y2="${baseline}" class="property-zero-line"></line>${bars}</svg>`;
}

function propertyMonthlyResultChart(properties) {
  const width = 680;
  const height = 300;
  const padding = { top: 22, right: 22, bottom: 68, left: 66 };
  const values = properties.map((asset) => Number(asset.effectiveCashflow || 0));
  let minimum = Math.min(0, ...values);
  let maximum = Math.max(0, ...values);
  if (minimum === maximum) maximum = minimum + 1;
  const paddingValue = Math.max((maximum - minimum) * .12, 1);
  if (maximum > 0) maximum += paddingValue;
  if (minimum < 0) minimum -= paddingValue;
  const range = Math.max(maximum - minimum, 1);
  const baseline = padding.top + ((maximum - 0) / range) * (height - padding.top - padding.bottom);
  const y = (value) => padding.top + ((maximum - Number(value || 0)) / range) * (height - padding.top - padding.bottom);
  const ticks = Array.from({ length: 5 }, (_, index) => maximum - (range * index / 4));
  const grid = ticks.map((value) => `<line x1="${padding.left}" y1="${y(value)}" x2="${width - padding.right}" y2="${y(value)}" class="property-grid-line"></line><text x="${padding.left - 10}" y="${y(value) + 4}" text-anchor="end" class="property-axis-label">${chartValueLabel(value)}</text>`).join("");
  const plotWidth = width - padding.left - padding.right;
  const slotWidth = plotWidth / Math.max(properties.length, 1);
  const barWidth = Math.min(78, Math.max(34, slotWidth * .48));
  const bars = properties.map((asset, index) => {
    const value = Number(asset.effectiveCashflow || 0);
    const x = padding.left + slotWidth * index + (slotWidth - barWidth) / 2;
    const center = x + barWidth / 2;
    const barY = value >= 0 ? y(value) : baseline;
    const barHeight = Math.max(1, Math.abs(y(value) - baseline));
    const labelY = height - 36;
    return `<g><title>${escapeHtml(asset.label)} · Ergebnis ${escapeHtml(formatEuro(value, true))} monatlich</title><rect x="${x}" y="${barY}" width="${barWidth}" height="${barHeight}" rx="5" class="property-result-segment ${value < 0 ? "negative" : "positive"}"></rect><text x="${center}" y="${value >= 0 ? Math.max(padding.top + 12, barY - 7) : Math.min(height - padding.bottom - 5, barY + barHeight + 15)}" text-anchor="middle" class="property-result-label ${value < 0 ? "negative" : ""}">${chartValueLabel(value)}</text><text x="${center}" y="${labelY}" text-anchor="end" transform="rotate(-28 ${center} ${labelY})" class="property-axis-label property-name-label">${escapeHtml(asset.label)}</text></g>`;
  }).join("");
  return `<svg class="property-svg-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Monatliches Ergebnis der Immobilien">${grid}<line x1="${padding.left}" y1="${baseline}" x2="${width - padding.right}" y2="${baseline}" class="property-zero-line"></line>${bars}</svg>`;
}

function renderPropertyGroup(title, properties, emptyText) {
  if (!properties.length) return `<section class="property-group-panel"><div class="property-group-heading"><div><h3>${title}</h3><small>0 Objekte</small></div><button class="secondary" data-tab="assets">Werte anpassen</button></div><div class="empty-state property-empty-state"><strong>Keine Immobilien erfasst.</strong><p>${emptyText}</p></div></section>`;
  const summary = summarizePropertyGroup(properties);
  const loanToValueRate = summary.value ? (summary.loan / summary.value) * 100 : 0;
  const hasOverfinancing = properties.some((asset) => Number(asset.overFinancedBy || 0) > 0);
  return `<section class="property-group-panel"><div class="property-group-heading"><div><h3>${title}</h3><small>${properties.length} ${properties.length === 1 ? "Objekt" : "Objekte"}</small></div><button class="secondary" data-tab="assets">Werte anpassen</button></div><div class="property-group-kpis"><div><span>Akt. Wert</span><strong>${formatEuro(summary.value)}</strong></div><div class="debt"><span>Darlehensstand</span><strong>${formatEuro(summary.loan)}</strong><small>${formatPercent(loanToValueRate)} Beleihung</small></div><div class="equity"><span>Nettovermögen</span><strong class="${summary.equity < 0 ? "negative-value" : ""}">${formatEuro(summary.equity)}</strong></div><div><span>Ergebnis (mtl.)</span><strong class="${summary.cashflow < 0 ? "negative-value" : "positive-value"}">${formatEuro(summary.cashflow)}</strong></div></div><div class="property-visual-grid"><section class="property-chart-card"><div class="property-chart-heading"><div><h4>Wert und Finanzierung</h4><p>Darlehensstand und Nettovermögen ergeben gemeinsam den aktuellen Objektwert.</p></div></div>${propertyValueDebtChart(properties)}<div class="property-chart-legend"><span><i class="debt"></i>Darlehensstand</span><span><i class="equity"></i>Nettovermögen</span><span><i class="marker"></i>Wertmarke bei Überfinanzierung</span></div></section><section class="property-chart-card"><div class="property-chart-heading"><div><h4>Ergebnis (mtl.)</h4><p>Überschuss oder Zuschussbedarf je Objekt.</p></div></div>${propertyMonthlyResultChart(properties)}<div class="property-chart-legend"><span><i class="result-positive"></i>Überschuss</span><span><i class="result-negative"></i>Zuschussbedarf</span></div></section></div>${hasOverfinancing ? `<div class="notice property-warning">Mindestens ein Darlehensstand liegt über dem aktuellen Immobilienwert. Die Wertmarke kennzeichnet die Unterdeckung in der Grafik.</div>` : ""}</section>`;
}

function renderProperties() {
  setText("property-count", currentResult.properties.count);
  setText("property-module-value", formatEuro(currentResult.properties.propertyValue));
  setText("property-loan-total", formatEuro(currentResult.properties.propertyLoanTotal));
  setText("property-loan-rate", formatPercent(currentResult.properties.loanToValueRate));
  setText("property-cashflow", formatEuro(currentResult.properties.propertyCashflow));
  setText("property-net-value", formatEuro(currentResult.properties.netPropertyValue));
  setText("property-gross-rent", formatEuro(currentResult.properties.grossRent));
  setText("property-operating-costs", formatEuro(currentResult.properties.operatingCosts));
  setText("property-debt-service", formatEuro(currentResult.properties.debtService));
  setText("property-sale-proceeds", formatEuro(currentResult.properties.netSaleProceeds));
  document.getElementById("property-assets-body").innerHTML = currentResult.properties.properties.map((asset) => `<tr><td><strong>${escapeHtml(asset.label)}</strong><small>${asset.cashflowMode === "calculated" ? "Cashflow berechnet" : "Cashflow manuell"}</small></td><td>${asset.propertyUse === "home" ? "Eigenheim" : "Kapitalanlage"}</td><td>${formatEuro(asset.currentValue)}</td><td><strong class="property-debt-value">${formatEuro(asset.loanBalance)}</strong><small>${asset.loanCount ? `${asset.loanCount} ${asset.loanCount === 1 ? "Darlehen" : "Darlehen"} · ${formatPercent(asset.loanToValueRate)}` : "Kein Darlehen zugeordnet"}</small></td><td><strong class="${asset.equity < 0 ? "negative-value" : "positive-value"}">${formatEuro(asset.equity)}</strong><small>${formatPercent(asset.equityRate)} Eigenkapitalquote</small></td><td>${formatEuro(asset.grossRent)}</td><td>${formatEuro(asset.operatingCosts)}</td><td>${formatEuro(asset.debtService)}</td><td><strong class="${asset.effectiveCashflow < 0 ? "negative-value" : "positive-value"}">${formatEuro(asset.effectiveCashflow)}</strong></td><td>${formatPercent(asset.netYield)}</td><td><button class="secondary" data-edit-asset="${asset.id}">Details</button></td></tr>`).join("") || `<tr><td colspan="11">Keine Immobilien erfasst</td></tr>`;
  const homeProperties = currentResult.properties.properties.filter((asset) => asset.propertyUse === "home");
  const investmentProperties = currentResult.properties.properties.filter((asset) => asset.propertyUse !== "home");
  const unassignedNotice = currentResult.properties.unassignedPropertyLoanTotal > 0 ? `<div class="notice property-warning"><strong>${formatEuro(currentResult.properties.unassignedPropertyLoanTotal)} Immobilienkredit noch keinem Objekt zugeordnet.</strong> Die Portfoliosumme berücksichtigt ihn; ordne ihn in den Kreditdetails einer Immobilie zu, damit er in der Objektspalte erscheint.</div>` : "";
  document.getElementById("property-chart").innerHTML = `${unassignedNotice}${renderPropertyGroup("Eigenheim", homeProperties, "Füge eine Immobilie hinzu oder kennzeichne sie in den Details als persönliche Residenz.")}${renderPropertyGroup("Kapitalanlagen", investmentProperties, "Füge eine Immobilie hinzu und kennzeichne sie als Kapitalanlage.")}`;
}

function renderSavings() {
  setText("savings-monthly", formatEuro(currentResult.savings.monthlySavings));
  setText("savings-annual", formatEuro(currentResult.savings.annualSavings));
  setText("savings-rate", formatPercent(currentResult.savings.savingsRate));
  setText("savings-target-gap", formatEuro(currentResult.savings.targetGap));
  document.getElementById("savings-target-rate").value = currentPlan.savingsSettings.targetRate || 0;
  document.getElementById("savings-target-amount").value = currentPlan.savingsSettings.targetAmount || 0;
  const target = Math.max(Number(currentResult.savings.targetAmount || 0), 1);
  document.getElementById("savings-progress").style.width = `${Math.min(100, Math.max(0, (currentResult.savings.annualSavings / target) * 100))}%`;
  const savingsPanel = document.querySelector('[data-panel="savings"] .panel');
  const savingsForm = savingsPanel?.querySelector(".form-grid");
  if (savingsForm && !document.getElementById("savings-goals")) savingsForm.insertAdjacentHTML("beforebegin", `<div class="savings-goal-grid" id="savings-goals"></div>`);
  const targetRate = Math.max(Number(currentPlan.savingsSettings.targetRate || 0), 0);
  const savingsRate = Number(currentResult.savings.savingsRate || 0);
  const amountProgress = Math.min(100, Math.max(0, (Number(currentResult.savings.annualSavings || 0) / target) * 100));
  const rateProgress = targetRate > 0 ? Math.min(100, Math.max(0, (savingsRate / targetRate) * 100)) : 100;
  const targetGap = Number(currentResult.savings.targetGap || 0);
  const monthlyGap = Math.max(0, targetGap / 12);
  document.getElementById("savings-goals").innerHTML = `<article class="goal-card ${targetGap <= 0 ? "reached" : "gap"}"><div><span>Jahresziel</span><strong>${Math.round(amountProgress)} %</strong></div><div class="goal-track" role="progressbar" aria-label="Fortschritt zum jährlichen Sparziel" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(amountProgress)}"><i style="width:${amountProgress}%"></i></div><p>${formatEuro(currentResult.savings.annualSavings)} von ${formatEuro(target)}</p><small>${targetGap <= 0 ? "Jahresziel erreicht" : `${formatEuro(monthlyGap)} zusätzliche Sparrate pro Monat bis zum Ziel`}</small></article><article class="goal-card ${targetRate === 0 || savingsRate >= targetRate ? "reached" : "gap"}"><div><span>Ziel-Sparquote</span><strong>${Math.round(rateProgress)} %</strong></div><div class="goal-track" role="progressbar" aria-label="Fortschritt zur Ziel-Sparquote" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(rateProgress)}"><i style="width:${rateProgress}%"></i></div><p>${formatPercent(savingsRate)} von ${formatPercent(targetRate)}</p><small>${targetRate === 0 ? "Kein Quotenziel hinterlegt" : savingsRate >= targetRate ? "Ziel-Sparquote erreicht" : `${formatPercent(targetRate - savingsRate)} fehlen zur Zielquote`}</small></article>`;
  const targetGapElement = document.getElementById("savings-target-gap");
  targetGapElement.classList.toggle("negative-value", targetGap > 0);
  targetGapElement.classList.toggle("positive-value", targetGap <= 0);
  document.getElementById("savings-progress").parentElement.hidden = true;
}

function renderRisk() {
  const riskPanel = document.querySelector('[data-panel="risk"]');
  const riskSummaryCards = riskPanel.querySelector(".two-column");
  riskSummaryCards?.classList.add("risk-summary-cards");
  let riskVisualGrid = riskPanel.querySelector("#risk-visual-grid");
  if (!riskVisualGrid) {
    riskVisualGrid = document.createElement("div");
    riskVisualGrid.id = "risk-visual-grid";
    riskVisualGrid.className = "risk-visual-grid";
  }
  riskSummaryCards?.insertAdjacentElement("afterend", riskVisualGrid);
  const renderCoverageChart = (kind, title, contracts, coverage, need, baselineLabel, baselineValue) => {
    const additiveBaseline = kind === "death";
    const totalAvailable = roundMoney(Number(coverage || 0) + (additiveBaseline ? Number(baselineValue || 0) : 0));
    const gap = roundMoney(totalAvailable - Number(need || 0));
    const maximum = Math.max(Math.abs(Number(need || 0)), Math.abs(Number(coverage || 0)), Math.abs(Number(totalAvailable || 0)), 1);
    const rows = contracts.map((contract) => {
      const value = kind === "death" ? Number(contract.insuredSum || 0) : Number(contract.monthlyBenefit || 0);
      return `<div class="risk-bar-row"><span><i class="risk-dot"></i>${escapeHtml(contract.label)}</span><b>${formatEuro(value)}</b><div class="risk-bar-track"><i style="width:${Math.max(3, Math.round((Math.abs(value) / maximum) * 100))}%"></i></div></div>`;
    }).join("");
    const coverageWidth = Math.max(3, Math.round((Math.abs(Number(coverage || 0)) / maximum) * 100));
    const needWidth = Math.max(3, Math.round((Math.abs(Number(need || 0)) / maximum) * 100));
    const baseline = additiveBaseline ? `<div class="risk-baseline"><span>${baselineLabel}</span><b>+ ${formatEuro(baselineValue)}</b></div><div class="risk-total"><span>Verfügbar gesamt</span><b>${formatEuro(totalAvailable)}</b></div>` : "";
    return `<section class="risk-visual-card" aria-label="${escapeHtml(title)}: ${escapeHtml(formatEuro(totalAvailable))} verfügbar bei ${escapeHtml(formatEuro(need))} Bedarf"><div class="risk-card-heading"><h3>${title}</h3><button class="secondary" data-action="focus-risk-contracts">Werte anpassen</button></div><div class="risk-scale"><span>0 €</span><span>${formatEuro(maximum / 2)}</span><span>${formatEuro(maximum)}</span></div>${rows}<div class="risk-bar-row total"><span>Absicherung gesamt</span><b>${formatEuro(coverage)}</b><div class="risk-bar-track"><i style="width:${coverageWidth}%"></i></div></div>${baseline}<div class="risk-bar-row need"><span>Bedarf</span><b>${formatEuro(need)}</b><div class="risk-bar-track"><i style="width:${needWidth}%"></i></div></div><div class="risk-gap ${gap >= 0 ? "covered" : "open"}"><span>${gap >= 0 ? "Überschuss" : "Offene Lücke"}</span><strong>${formatEuro(Math.abs(gap), true)}</strong></div></section>`;
  };
  riskVisualGrid.innerHTML = [
    renderCoverageChart("death", "Absicherung im Todesfall", currentResult.risk.contracts.filter((contract) => contract.type === "death" && contract.active), currentResult.risk.deathCoverage, currentResult.risk.deathNeed, "Anrechenbares Nettovermögen", currentResult.risk.deathAvailableCapital),
    renderCoverageChart("disability", "Absicherung bei Berufsunfähigkeit", currentResult.risk.contracts.filter((contract) => contract.type === "disability" && contract.active), currentResult.risk.disabilityCoverage, currentResult.risk.disabilityNeed, "Monatlicher Bedarf", currentResult.risk.disabilityNeed)
  ].join("");
  setText("death-coverage", formatEuro(currentResult.risk.deathCoverage));
  setText("death-need", formatEuro(currentResult.risk.deathNeed));
  setText("death-capital", formatEuro(currentResult.risk.deathAvailableCapital));
  setText("death-ratio", formatPercent(currentResult.risk.deathCoverageRatio));
  setText("death-gap", formatEuro(currentResult.risk.deathGap));
  setText("disability-coverage", formatEuro(currentResult.risk.disabilityCoverage));
  setText("disability-need", formatEuro(currentResult.risk.disabilityNeed));
  setText("disability-ratio", formatPercent(currentResult.risk.disabilityCoverageRatio));
  setText("disability-gap", formatEuro(currentResult.risk.disabilityGap));
  document.getElementById("death-gap").classList.toggle("negative-value", Number(currentResult.risk.deathGap || 0) > 0);
  document.getElementById("disability-gap").classList.toggle("negative-value", Number(currentResult.risk.disabilityGap || 0) > 0);
  setText("risk-premiums", formatEuro(currentResult.risk.monthlyPremiums));
  document.getElementById("risk-death-years").value = currentPlan.riskSettings.deathNeedYears;
  document.getElementById("risk-additional-death").value = currentPlan.riskSettings.additionalDeathNeed;
  document.getElementById("risk-disability-percent").value = currentPlan.riskSettings.disabilityNeedPercent;
  document.getElementById("risk-disability-minimum").value = currentPlan.riskSettings.disabilityMinimumNeed;
  document.getElementById("risk-include-debt").checked = currentPlan.riskSettings.includeLiabilitiesInDeathNeed === true;
  document.getElementById("risk-offset-assets").checked = currentPlan.riskSettings.offsetPositiveNetWorth !== false;
  document.getElementById("risk-contracts-body").innerHTML = currentResult.risk.contracts.map((contract) => `<tr class="${contract.active ? "" : "inactive-contract"}"><td><input data-risk-id="${contract.id}" data-risk-field="label" value="${escapeHtml(contract.label)}"></td><td><select data-risk-id="${contract.id}" data-risk-field="type"><option value="death" ${contract.type === "death" ? "selected" : ""}>Todesfall</option><option value="disability" ${contract.type === "disability" ? "selected" : ""}>Berufsunfähigkeit</option></select></td><td><input data-risk-id="${contract.id}" data-risk-field="insuredSum" type="number" step="100" value="${contract.insuredSum || 0}"></td><td><input data-risk-id="${contract.id}" data-risk-field="monthlyBenefit" type="number" step="50" value="${contract.monthlyBenefit || 0}"></td><td><input data-risk-id="${contract.id}" data-risk-field="monthlyPremium" type="number" step="1" value="${contract.monthlyPremium || 0}"></td><td><input data-risk-id="${contract.id}" data-risk-field="endDate" type="date" value="${escapeHtml(contract.endDate || "")}"></td><td><span class="status-pill ${contract.active ? "active" : "inactive"}">${contract.active ? "Aktiv" : "Abgelaufen"}</span></td><td><div class="row-actions"><button class="secondary" data-edit-risk="${contract.id}">Details</button><button class="icon-button danger-quiet" data-remove-risk="${contract.id}" title="Vertrag löschen">×</button></div></td></tr>`).join("") || `<tr><td colspan="8">Keine Verträge erfasst</td></tr>`;
}

function renderTracking() {
  setText("tracking-first", formatEuro(currentResult.tracking.first));
  setText("tracking-latest", formatEuro(currentResult.tracking.latest));
  setText("tracking-change", `${formatEuro(currentResult.tracking.change)} (${formatPercent(currentResult.tracking.changePercent)})`);
  setText("tracking-trend", currentResult.tracking.change >= 0 ? "Aufwärts" : "Abwärts");
  const trackingLabels = currentResult.tracking.snapshots.map((snapshot) => escapeHtml(snapshot.date || ""));
  const currentValues = { total: currentResult.tracking.latest, ...currentResult.balance.byType, debt: currentResult.balance.liabilities };
  const trackingSeries = [
    { key: "total", label: "Gesamtvermögen", color: "#4e8d75", areaColor: "#dfeee7" },
    ...assetTypes.map((type) => ({ key: type, label: assetLabels[type], color: { liquidity: "#7aaebd", property: "#78a93e", security: "#4d7da4", crypto: "#dca33e", preciousMetal: "#d5b84d", pension: "#7e9d8d", participation: "#46515d" }[type], areaColor: { liquidity: "#e1f0f2", property: "#e5f0d7", security: "#e2edf6", crypto: "#f5ebce", preciousMetal: "#f5efcf", pension: "#e5eee8", participation: "#e9edf1" }[type] })),
    { key: "debt", label: "Kredite (Schulden)", color: "#b14b5a", areaColor: "#f6e2e5" }
  ];
  const reference = Math.max(Math.abs(Number(currentResult.tracking.latest || 0)), 1);
  const visibleTrackingSeries = trackingSeries.filter((series) => {
    if (series.key === "total") return true;
    if (Math.abs(Number(currentValues[series.key] || 0)) > 0.005) return true;
    return currentResult.tracking.snapshots.some((snapshot) => {
      const value = series.key === "debt" ? snapshot.debt : snapshot.byType?.[series.key];
      return Number.isFinite(Number(value)) && Math.abs(Number(value)) > 0.005;
    });
  });
  const seriesCards = visibleTrackingSeries.map((series) => {
    const currentValue = Number(currentValues[series.key] || 0);
    const ratio = series.key === "total" ? 1 : currentValue / reference;
    const hasRecordedBreakdown = series.key === "total" || currentResult.tracking.snapshots.every((snapshot) => series.key === "debt" ? Number.isFinite(Number(snapshot.debt)) : Number.isFinite(Number(snapshot.byType?.[series.key])));
    const values = currentResult.tracking.snapshots.map((snapshot) => {
      if (series.key === "total") return roundMoney(Number(snapshot.netWorth || 0));
      if (series.key === "debt" && Number.isFinite(Number(snapshot.debt))) return roundMoney(Number(snapshot.debt));
      if (Number.isFinite(Number(snapshot.byType?.[series.key]))) return roundMoney(Number(snapshot.byType[series.key]));
      return roundMoney(Number(snapshot.netWorth || 0) * ratio);
    });
    const targetTab = series.key === "property" ? "properties" : series.key === "debt" ? "liquidity" : series.key === "total" ? "dashboard" : "savings";
    const dataStatus = hasRecordedBreakdown ? "Erfasste Einzelwerte" : "Aus Gesamtvermögen geschätzt";
    return `<section class="tracking-series-card"><div class="tracking-series-heading"><div><h3>${escapeHtml(series.label)}</h3><strong>${formatEuro(currentValue)}</strong><small class="tracking-data-status ${hasRecordedBreakdown ? "recorded" : "estimated"}">${dataStatus}</small></div><button class="secondary" data-tab="${targetTab}">${series.key === "debt" ? "Liquidität öffnen" : series.key === "total" ? "Dashboard öffnen" : "Zum Modul →"}</button></div>${svgLineChart(values, trackingLabels, { color: series.color, areaColor: series.areaColor, ariaLabel: `${series.label} im Zeitverlauf` })}</section>`;
  }).join("");
  const hiddenSeriesCount = trackingSeries.length - visibleTrackingSeries.length;
  const visibilityNote = hiddenSeriesCount > 0 ? `<div class="tracking-visibility-note">${hiddenSeriesCount} Kategorien ohne Bestand oder Verlauf ausgeblendet</div>` : "";
  document.getElementById("tracking-chart").innerHTML = `<div class="tracking-hover" id="tracking-hover">Punkt auswählen oder überfahren, um Datum und Wert zu sehen.</div>${visibilityNote}${seriesCards || "<p>Noch keine Tracking-Snapshots</p>"}`;
  document.getElementById("tracking-editor-body").innerHTML = currentResult.tracking.snapshots.map((snapshot) => `<tr><td><input data-tracking-id="${snapshot.id || snapshot.date}" data-tracking-field="date" type="date" value="${escapeHtml(snapshot.date)}"></td><td><input data-tracking-id="${snapshot.id || snapshot.date}" data-tracking-field="netWorth" type="number" step="100" value="${snapshot.netWorth}"></td><td><input data-tracking-id="${snapshot.id || snapshot.date}" data-tracking-field="total" type="number" step="100" value="${snapshot.total}"></td><td><input data-tracking-id="${snapshot.id || snapshot.date}" data-tracking-field="note" value="${escapeHtml(snapshot.note)}"></td><td><button class="icon-button" data-remove-tracking="${snapshot.id || snapshot.date}" title="Snapshot löschen">×</button></td></tr>`).join("") || `<tr><td colspan="5">Keine Snapshots erfasst</td></tr>`;
}

function renderFutureDistribution() {
  const distribution = Object.entries(currentResult.forecast.categoriesAtFreedom || currentResult.forecast.categoriesAtEnd || currentResult.balance.byType).filter(([, value]) => Number(value || 0) > 0).map(([type, value]) => ({ type, value: Number(value) }));
  const distributionTotal = distribution.reduce((total, entry) => total + entry.value, 0);
  const freedomRow = currentResult.forecast.phaseMonthly?.[currentResult.forecast.freedomMonth] || currentResult.forecast.monthly.at(-1);
  const futureLiabilities = Number(freedomRow?.liabilities || 0);
  const futureNetWorth = distributionTotal + futureLiabilities;
  const colors = { property: "#a6c99b", liquidity: "#c6dce8", security: "#5d8fb0", crypto: "#dba754", preciousMetal: "#e2c05a", pension: "#7aa88d", participation: "#46515d" };
  let gradientOffset = 0;
  const gradientParts = distribution.map((entry) => { const start = gradientOffset; gradientOffset += distributionTotal ? (entry.value / distributionTotal) * 100 : 0; return (colors[entry.type] || "#94a3b8") + " " + start + "% " + gradientOffset + "%"; });
  const donut = document.getElementById("future-networth-donut");
  if (!donut) return;
  donut.style.background = "conic-gradient(" + (gradientParts.join(",") || "#e7edf5 0 100%") + ")";
  const total = donut.querySelector("strong");
  if (total) total.textContent = formatEuro(futureNetWorth);
  const distributionHtml = distribution.map((entry) => "<div class=\"distribution-row\"><span><i style=\"background:" + (colors[entry.type] || "#94a3b8") + "\"></i>" + (assetLabels[entry.type] || entry.type) + "</span><b>" + formatPercent(distributionTotal ? (entry.value / distributionTotal) * 100 : 0) + " " + formatEuro(entry.value) + "</b></div>").join("");
  document.getElementById("future-distribution").innerHTML = (distributionHtml || "<p>Keine Verteilung vorhanden</p>") + "<div class=\"metric-list-row\"><span>Abzüge Kredite</span><b class=\"negative-value\">" + formatEuro(futureLiabilities) + "</b></div>";
}

function phaseChartSvgLegacy(rows, mode, selectedIndex, currentAge) {
  const width = 780;
  const height = 300;
  const padding = { top: 22, right: 24, bottom: 42, left: 56 };
  const ages = rows.map((entry) => currentAge + Math.max(0, Number(entry.monthIndex || 1) - 1) / 12);
  const values = rows.map((entry) => mode === "wealth" ? Number(entry.netWorth || 0) : Number(entry.passiveIncome || 0) + Number(entry.pensionIncome || 0));
  const maximumAge = Math.max(90, currentAge + Math.max(rows.length - 1, 1) / 12);
  const maximum = Math.max(1, ...values.map((value) => Math.abs(value)));
  const minimum = mode === "wealth" ? 0 : Math.min(0, ...values);
  const range = Math.max(maximum - minimum, 1);
  const x = (age) => padding.left + ((age - currentAge) / Math.max(maximumAge - currentAge, 1)) * (width - padding.left - padding.right);
  const y = (value) => padding.top + ((maximum - Number(value || 0)) / range) * (height - padding.top - padding.bottom);
  const zeroY = y(0);
  const points = values.map((value, index) => `${x(ages[index])},${y(value)}`);
  const areaPath = points.length ? `M ${x(ages[0])} ${zeroY} L ${points.join(" L ")} L ${x(ages[ages.length - 1])} ${zeroY} Z` : "";
  const linePath = points.length ? `M ${points.join(" L ")}` : "";
  const ticks = [maximum, maximum / 2, 0, minimum / 2, minimum].filter((value, index, all) => all.findIndex((candidate) => Math.abs(candidate - value) < 0.01) === index);
  const grid = ticks.map((value) => `<line x1="${padding.left}" y1="${y(value)}" x2="${width - padding.right}" y2="${y(value)}" class="chart-grid-line"></line><text x="${padding.left - 9}" y="${y(value) + 4}" text-anchor="end" class="chart-axis-label">${chartValueLabel(value)}</text>`).join("");
  const ageTicks = Array.from({ length: Math.floor((maximumAge - currentAge) / 5) + 1 }, (_, index) => Math.round(currentAge / 5) * 5 + index * 5).filter((age) => age >= currentAge && age <= maximumAge).map((age) => `<text x="${x(age)}" y="${height - 15}" text-anchor="middle" class="chart-axis-label">${age}</text>`).join("");
  const selected = rows[Math.min(Math.max(Number(selectedIndex || 0), 0), Math.max(rows.length - 1, 0))];
  const selectedAge = selected ? currentAge + Math.max(0, Number(selected.monthIndex || 1) - 1) / 12 : currentAge;
  const selectedValue = selected ? (mode === "wealth" ? selected.netWorth : Number(selected.passiveIncome || 0) + Number(selected.pensionIncome || 0)) : 0;
  const markers = `<line x1="${x(currentAge)}" y1="${padding.top}" x2="${x(currentAge)}" y2="${height - padding.bottom}" class="phase-marker current"></line><line x1="${x(currentResult.forecast.pension.entryAge || 67)}" y1="${padding.top}" x2="${x(currentResult.forecast.pension.entryAge || 67)}" y2="${height - padding.bottom}" class="phase-marker pension"></line><line x1="${x(selectedAge)}" y1="${padding.top}" x2="${x(selectedAge)}" y2="${height - padding.bottom}" class="phase-marker selected"></line>`;
  const circles = values.map((value, index) => `<circle cx="${x(ages[index])}" cy="${y(value)}" r="${index === Number(selectedIndex) ? 6 : 3}" class="phase-point ${index === Number(selectedIndex) ? "selected" : ""}" data-phase-point="${index}" data-value="${escapeHtml(formatEuro(value, true))}"><title>${escapeHtml(formatEuro(value, true))}</title></circle>`).join("");
  const color = mode === "wealth" ? "#78a93e" : "#91c99b";
  return `<div class="phase-visual"><svg class="phase-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${mode === "wealth" ? "Vermögensentwicklung nach Lebensalter" : "Passiver Cashflow und Rente nach Lebensalter"}">${grid}<line x1="${padding.left}" y1="${zeroY}" x2="${width - padding.right}" y2="${zeroY}" class="chart-zero-line"></line><path d="${areaPath}" fill="${mode === "wealth" ? "#9bc66a" : "#a6d4a8"}" class="phase-area"></path><path d="${linePath}" stroke="${color}" class="phase-line"></path>${markers}${circles}${ageTicks}</svg><div class="phase-chart-legend"><span class="phase-current">${currentAge} J. Start</span><span class="phase-pension">${currentResult.forecast.pension.entryAge || 67} J. Rente</span><span class="phase-selected">Auswahl: ${Math.round(selectedAge)} J. · ${formatEuro(selectedValue, true)}</span></div></div>`;
}

function phaseLabel(phase) {
  return ({ accumulation: "Ansparphase", withdrawal: "Entnahmephase", retirement: "Rentenphase" })[phase] || "Planungsphase";
}

function renderPhaseOutcome(targetId) {
  const target = document.getElementById(targetId);
  if (!target) return;
  const forecast = currentResult.forecast;
  const currentAge = forecast.pension.currentAge == null ? 36 : Number(forecast.pension.currentAge);
  const freedomAge = forecast.financialFreedomAge == null ? currentAge : Number(forecast.financialFreedomAge);
  const shortfallAge = forecast.firstShortfallMonth == null ? null : currentAge + Number(forecast.firstShortfallMonth) / 12;
  const statusCopy = forecast.successStatus === "achieved"
    ? { title: "Wunschbudget dauerhaft gedeckt", detail: forecast.goalUsesFutureIncome ? `${formatEuro(forecast.desiredMonthlyBudget, true)} monatlich sind ab ${Math.round(freedomAge)} Jahren finanzierbar; spätere Renten und passive Einnahmen sind im Zielpfad bereits eingerechnet.` : `${formatEuro(forecast.desiredMonthlyBudget, true)} monatlich sind ab ${Math.round(freedomAge)} Jahren über die vollständige Entnahmephase finanzierbar.`, className: "achieved" }
    : forecast.successStatus === "depleted"
      ? { title: "Wunschbudget zunächst gedeckt, aber nicht dauerhaft", detail: `Bei unveränderten Annahmen entsteht${shortfallAge == null ? "" : ` ab ${shortfallAge.toFixed(1).replace(".", ",")} Jahren`} eine Versorgungslücke.`, className: "depleted" }
      : { title: "Wunschbudget noch nicht gedeckt", detail: `Nachhaltig finanzierbar sind ${formatEuro(forecast.sustainableMonthlyBudget, true)} statt gewünschter ${formatEuro(forecast.desiredMonthlyBudget, true)}.`, className: "gap" };
  const sustainability = forecast.capitalSustainable
    ? `Bis zum Ende der ${forecast.withdrawalYears}-jährigen Entnahme gedeckt`
    : shortfallAge == null ? "Kapitalengpass erkannt" : `Kapitalengpass ab ${shortfallAge.toFixed(1).replace(".", ",")} Jahren`;
  target.className = `phase-outcome phase-outcome-${statusCopy.className}`;
  target.innerHTML = `<div class="phase-outcome-status"><span class="phase-outcome-icon" aria-hidden="true"></span><div><strong>${statusCopy.title}</strong><small>${statusCopy.detail}</small></div></div><div class="phase-outcome-grid"><div><span>Wunschbudget</span><strong>${formatEuro(forecast.desiredMonthlyBudget, true)}</strong><small>Unabhängige Einnahmen ${formatEuro(forecast.independentIncomeAtFreedom, true)}</small></div><div><span>Entnahme benötigt</span><strong>${formatEuro(forecast.desiredWithdrawalAtFreedom, true)}</strong><small>Konstante Basis ${formatEuro(forecast.affordableMonthlyWithdrawal, true)}${forecast.goalUsesFutureIncome ? " · spätere Einnahmen im Zielpfad" : ` · ${forecast.withdrawalYears} Jahre`}</small></div><div><span>Zielkapital</span><strong>${formatEuro(forecast.requiredCapitalForGoal)}</strong><small class="${forecast.capitalGapForGoal > 0 ? "negative-value" : "positive-value"}">${forecast.capitalGapForGoal > 0 ? `${formatEuro(forecast.capitalGapForGoal)} fehlen` : `${formatEuro(forecast.capitalSurplusForGoal)} Überschuss`}</small></div><div><span>Kapitalreichweite</span><strong class="${forecast.capitalSustainable ? "positive-value" : "negative-value"}">${forecast.capitalSustainable ? "Stabil" : "Engpass"}</strong><small>${sustainability}</small></div></div>`;
}

function phaseControlIds(prefix) {
  const base = prefix === "simulation" ? "phase" : `${prefix}-phase`;
  return {
    container: `${base}-time-navigation`,
    year: `${base}-year-select`,
    month: `${base}-month-select`,
    readout: `${base}-slider-readout`
  };
}

function phaseNavigationMarkup(prefix) {
  const ids = phaseControlIds(prefix);
  return `<div class="phase-time-navigation" id="${ids.container}"><div class="phase-time-summary"><div><span>Zeitpunkt der Projektion</span><small>Jahr und Monat präzise auswählen oder schrittweise wechseln</small></div><strong id="${ids.readout}"></strong></div><div class="phase-time-controls"><button type="button" class="secondary" data-phase-step="-12" data-phase-prefix="${prefix}">← 1 Jahr</button><button type="button" class="secondary" data-phase-step="-1" data-phase-prefix="${prefix}">← 1 Monat</button><label>Jahr<select id="${ids.year}" data-phase-year-select="${prefix}"></select></label><label>Monat<select id="${ids.month}" data-phase-month-select="${prefix}"></select></label><button type="button" class="secondary" data-phase-step="1" data-phase-prefix="${prefix}">1 Monat →</button><button type="button" class="secondary" data-phase-step="12" data-phase-prefix="${prefix}">1 Jahr →</button></div></div>`;
}

function renderPhasePair(prefix) {
  const simulationView = prefix === "simulation";
  const controlIds = phaseControlIds(prefix);
  const yearSelect = document.getElementById(controlIds.year);
  const monthSelect = document.getElementById(controlIds.month);
  const wealthChart = document.getElementById(simulationView ? "wealth-phase-chart" : `${prefix}-wealth-phase-chart`);
  const passiveChart = document.getElementById(simulationView ? "passive-phase-chart" : `${prefix}-passive-phase-chart`);
  if (!yearSelect || !monthSelect || !wealthChart || !passiveChart) return;
  const phaseRows = currentResult.forecast.phaseMonthly || currentResult.forecast.monthly;
  const selectedPhaseMonth = Math.min(Math.max(0, Number(currentPlan.forecastSettings.phaseMonth || 0)), Math.max(phaseRows.length - 1, 0));
  currentPlan.forecastSettings.phaseMonth = selectedPhaseMonth;
  const currentAge = currentResult.forecast.pension.currentAge == null ? 36 : Number(currentResult.forecast.pension.currentAge);
  const selectedPhaseRow = phaseRows[selectedPhaseMonth] || phaseRows[0];
  const availableYears = [...new Set(phaseRows.map((row) => Number(row.calendarYear)).filter(Number.isFinite))];
  yearSelect.innerHTML = availableYears.map((year) => `<option value="${year}">${year} · Alter ${Math.floor(ageAtCalendarMonth(year, 0) ?? (currentAge + year - availableYears[0]))}</option>`).join("");
  yearSelect.value = String(selectedPhaseRow?.calendarYear || availableYears[0] || new Date().getFullYear());
  const selectedYear = Number(yearSelect.value);
  const rowsInSelectedYear = phaseRows.filter((row) => Number(row.calendarYear) === selectedYear);
  monthSelect.innerHTML = rowsInSelectedYear.map((row) => `<option value="${row.monthIndex}">${MONTH_NAMES[Math.max(0, Number(row.calendarMonth || 1) - 1)]}</option>`).join("");
  monthSelect.value = String(selectedPhaseMonth);
  const selectedAge = currentAge + selectedPhaseMonth / 12;
  const phaseAge = `${selectedAge.toFixed(1).replace(".", ",")} Jahre`;
  const readout = document.getElementById(controlIds.readout);
  const selectedCapital = selectedPhaseRow && selectedPhaseMonth >= Number(currentResult.forecast.freedomMonth || 0)
    ? Number(selectedPhaseRow.goalCapitalBalance ?? selectedPhaseRow.withdrawalPlanBalance ?? 0)
    : Number(selectedPhaseRow?.availableCapitalRemaining || 0);
  if (readout) readout.textContent = selectedPhaseRow ? `${MONTH_NAMES[Math.max(0, Number(selectedPhaseRow.calendarMonth || 1) - 1)]} ${selectedPhaseRow.calendarYear} · ${phaseLabel(selectedPhaseRow.phase)} · ${phaseAge} · Zielkapital ${formatEuro(selectedCapital)} · Verfügbar ${formatEuro(selectedPhaseRow.goalAvailableIncome || 0, true)} von ${formatEuro(selectedPhaseRow.desiredMonthlyBudget || 0, true)}` : "Keine Forecastdaten";
  wealthChart.innerHTML = phaseRows.length ? phaseChartSvg(phaseRows, "wealth", selectedPhaseMonth, currentAge) : "<p>Keine Forecastdaten</p>";
  passiveChart.innerHTML = phaseRows.length ? phaseChartSvg(phaseRows, "passive", selectedPhaseMonth, currentAge) : "<p>Keine Forecastdaten</p>";
  renderPhaseOutcome(simulationView ? "simulation-phase-outcome" : `${prefix}-phase-outcome`);
}

function renderAnalysis() {
  setText("analysis-active-income", formatEuro(currentResult.cashflow.annual.activeIncome || 0));
  setText("analysis-passive-income", formatEuro(currentResult.cashflow.annual.passiveIncome || 0));
  setText("analysis-private-expenses", formatEuro(currentResult.cashflow.annual.privateExpense || 0));
  setText("analysis-debt-ratio", formatPercent(currentResult.balance.grossAssets ? (Math.abs(currentResult.balance.liabilities) / currentResult.balance.grossAssets) * 100 : 0));
  const visibleAssetTypes = assetTypes.filter((type) => Number(currentResult.balance.byType[type] || 0) > 0).sort((first, second) => Number(currentResult.balance.byType[second] || 0) - Number(currentResult.balance.byType[first] || 0));
  const maximum = Math.max(...visibleAssetTypes.map((type) => Number(currentResult.balance.byType[type] || 0)), 1);
  document.getElementById("analysis-assets").innerHTML = visibleAssetTypes.map((type) => `<div class="analysis-row"><span>${assetLabels[type]}</span><div><i style="width:${Math.max(2, Math.round(((currentResult.balance.byType[type] || 0) / maximum) * 100))}%"></i></div><b>${formatEuro(currentResult.balance.byType[type] || 0)}</b></div>`).join("") || `<div class="empty-state"><strong>Keine Vermögenswerte</strong><p>Erfasste Anlageklassen erscheinen hier nach Größe sortiert.</p></div>`;
  const analysisPanel = document.querySelector('[data-panel="analysis"]');
  const analysisCards = analysisPanel.querySelector(".card-grid.compact");
  if (analysisCards && !document.getElementById("analysis-overview")) analysisCards.insertAdjacentHTML("afterend", `<div class="analysis-overview-grid" id="analysis-overview"><section class="panel inset"><div class="compact-heading"><div><p class="eyebrow">Einnahmen und Mittelverwendung</p><h3>Jährliche Cashflow-Brücke</h3></div></div><div id="analysis-cashflow-chart"></div></section><section class="panel inset"><div class="compact-heading"><div><p class="eyebrow">Einordnung</p><h3>Wichtigste Signale</h3></div></div><div class="analysis-signal-list" id="analysis-signals"></div></section></div>`);
  const annual = currentResult.cashflow.annual;
  const cashflowRows = [
    { label: "Aktive Einnahmen", value: annual.activeIncome || 0, tone: "asset" },
    { label: "Passive Einnahmen", value: annual.passiveIncome || 0, tone: "asset" },
    { label: "Private Ausgaben", value: -Math.abs(Number(annual.privateExpense || 0)) },
    { label: "Sparen", value: -Math.abs(Number(currentResult.savings.annualSavings || 0)) },
    { label: "Jahres-Cashflow", value: annual.cashflow || 0, tone: "equity" }
  ];
  document.getElementById("analysis-cashflow-chart").innerHTML = signedBarChart(cashflowRows, { ariaLabel: "Jährliche Einnahmen, Ausgaben, Sparen und resultierender Cashflow" });
  const largestAssetType = visibleAssetTypes[0];
  const largestAssetShare = largestAssetType ? Number(currentResult.balance.assetShares[largestAssetType] || 0) : 0;
  const debtRatio = currentResult.balance.grossAssets ? (Math.abs(currentResult.balance.liabilities) / currentResult.balance.grossAssets) * 100 : 0;
  const cashflowPositive = Number(currentResult.cashflow.averageCashflow || 0) >= 0;
  document.getElementById("analysis-signals").innerHTML = `<div><span>Vermögensschwerpunkt</span><strong>${largestAssetType ? assetLabels[largestAssetType] : "Nicht belegt"}</strong><small>${largestAssetType ? `${formatPercent(largestAssetShare)} des Bruttovermögens` : "Noch keine Anlageklasse"}</small></div><div><span>Monatlicher Spielraum</span><strong class="${cashflowPositive ? "positive-value" : "negative-value"}">${formatEuro(currentResult.cashflow.averageCashflow, true)}</strong><small>${cashflowPositive ? "Positiver laufender Cashflow" : "Laufender Fehlbetrag"}</small></div><div><span>Schuldenquote</span><strong>${formatPercent(debtRatio)}</strong><small>${debtRatio <= 30 ? "Niedrige Belastung zum Vermögen" : debtRatio <= 60 ? "Mittlere Belastung zum Vermögen" : "Hohe Belastung zum Vermögen"}</small></div><div><span>Sparquote</span><strong>${formatPercent(currentResult.savings.savingsRate)}</strong><small>Ziel ${formatPercent(currentPlan.savingsSettings.targetRate || 0)}</small></div>`;
  if (!document.getElementById("analysis-detail")) analysisPanel.insertAdjacentHTML("beforeend", `<section class="panel" id="analysis-detail"><div class="panel-heading"><div><p class="eyebrow">Detailauswertung</p><h3>Objekte, Kredite und Cashflow</h3></div><div class="toolbar-actions"><button class="secondary" data-action="analysis-auto-fit">Spalten automatisch anpassen</button><button class="secondary" data-action="analysis-reset-columns">Spalten zurücksetzen</button></div></div><div class="analysis-detail-grid"><div><h4>Vermögenswerte</h4><div class="table-scroll"><table><thead><tr><th>Position</th><th>Typ</th><th>Wert</th><th>Anteil</th><th>CF mtl.</th><th>Rendite</th><th>Forecast</th></tr></thead><tbody id="analysis-assets-detail"></tbody></table></div></div><div><h4>Kredite</h4><div class="table-scroll"><table><thead><tr><th>Kredit</th><th>Bank</th><th>Restschuld</th><th>Zins</th><th>Tilgung</th><th>Rate</th></tr></thead><tbody id="analysis-loans-detail"></tbody></table></div></div></div><h4>Cashflow je Monat</h4><div class="table-scroll"><table><thead><tr><th>Monat</th><th>Brutto</th><th>Netto</th><th>Privat</th><th>Sparen</th><th>Objekt</th><th>Geschäft</th><th>Cashflow</th></tr></thead><tbody id="analysis-cashflow-detail"></tbody></table></div></section>`);
  document.getElementById("analysis-assets-detail").innerHTML = currentPlan.assets.map((asset) => `<tr><td>${escapeHtml(asset.label)}</td><td>${assetLabels[asset.type] || escapeHtml(asset.type)}</td><td>${formatEuro(asset.currentValue)}</td><td>${formatPercent(currentResult.balance.assetShares[asset.type] || 0)}</td><td>${formatEuro(asset.monthlyCashflow)}</td><td>${formatPercent(Number(asset.annualYield || 0) * 100)}</td><td>${asset.isForecastRelevant === false ? "Nein" : "Ja"}</td></tr>`).join("") || `<tr><td colspan="7">Keine Vermögenswerte erfasst</td></tr>`;
  document.getElementById("analysis-loans-detail").innerHTML = currentPlan.liabilities.map((loan) => { const schedule = currentResult.loanSchedules.find((entry) => entry.loanId === loan.id); const payment = schedule?.schedule[0]?.payment || 0; return `<tr><td>${escapeHtml(loan.label)}</td><td>${escapeHtml(loan.bank)}</td><td>${formatEuro(loan.remainingBalance)}</td><td>${formatPercent(Number(loan.interestRate || 0) * 100)}</td><td>${formatPercent(Number(loan.repaymentRate || 0) * 100)}</td><td>${formatEuro(payment)}</td></tr>`; }).join("") || `<tr><td colspan="6">Keine Kredite erfasst</td></tr>`;
  document.getElementById("analysis-cashflow-detail").innerHTML = currentResult.cashflow.monthly.map((entry) => `<tr><td>${entry.month}</td><td>${formatEuro(entry.grossIncome)}</td><td>${formatEuro(entry.netIncome)}</td><td>${formatEuro(entry.privateExpense)}</td><td>${formatEuro(entry.savings)}</td><td>${formatEuro(entry.objectExpense)}</td><td>${formatEuro(entry.businessExpense)}</td><td>${formatEuro(entry.cashflow)}</td></tr>`).join("");
}

function setAnalysisColumnMode(mode) {
  const detail = document.getElementById("analysis-detail");
  if (!detail) return;
  detail.classList.toggle("analysis-auto-fit", mode === "auto");
  detail.classList.toggle("analysis-fixed-columns", mode !== "auto");
  statusMessage = mode === "auto" ? "Analysespalten an Inhalte angepasst" : "Analysespalten auf Standardbreite zurückgesetzt";
  setText("status", statusMessage);
}

function ensureForecastGoalInputs() {
  const forecastPanel = document.querySelector('[data-panel="forecast"]');
  const assumptionGrid = document.getElementById("forecast-assumption-grid") || forecastPanel?.querySelector("section.panel > .form-grid");
  if (assumptionGrid) assumptionGrid.id = "forecast-assumption-grid";
  if (assumptionGrid && !document.getElementById("withdrawal-mode")) assumptionGrid.insertAdjacentHTML("afterbegin", `<label class="forecast-goal-input">Planungsmodus<select id="withdrawal-mode"><option value="desired-budget">Wunschbudget prüfen</option><option value="automatic">Maximale Entnahme berechnen</option></select><small>Wunschbudget liefert eine echte Zielprüfung</small></label><label class="forecast-goal-input">Wunschbudget gesamt (mtl.)<input id="desired-monthly-budget" type="number" min="0" step="50" inputmode="decimal"><small>Inklusive Rente und passiver Einnahmen</small></label><label class="forecast-goal-input">Geschützte Liquiditätsreserve<input id="protected-liquidity-reserve" type="number" min="0" step="500" inputmode="decimal"><small>Bleibt außerhalb der Entnahme</small></label>`);
  const withdrawalCard = document.getElementById("withdrawal")?.closest(".card");
  const withdrawalLabel = withdrawalCard?.querySelector("span");
  if (withdrawalLabel) withdrawalLabel.textContent = currentPlan?.forecastSettings?.withdrawalMode === "desired-budget" ? "Benötigte Entnahme" : "Maximale Entnahme";
}

function renderGoalPlanner() {
  const forecastPanel = document.querySelector('[data-panel="forecast"]');
  const forecastTablePanel = document.getElementById("forecast-table-panel");
  if (!forecastPanel || !forecastTablePanel) return;
  if (!document.getElementById("forecast-goal-panel")) forecastTablePanel.insertAdjacentHTML("beforebegin", `<section class="panel forecast-goal-panel" id="forecast-goal-panel"></section>`);
  const target = document.getElementById("forecast-goal-panel");
  const forecast = currentResult.forecast;
  const solution = forecast.solution || {};
  const coverage = Math.max(0, Number(forecast.goalCoverage || 0));
  const coverageWidth = Math.min(100, coverage);
  const shortfallAge = forecast.goalFirstShortfallMonth == null || forecast.pension.currentAge == null ? null : Number(forecast.pension.currentAge) + Number(forecast.goalFirstShortfallMonth) / 12;
  const status = forecast.goalStatus === "achieved"
    ? { title: "Wunschbudget vollständig finanzierbar", detail: forecast.goalUsesFutureIncome ? `Der monatsgenaue Zielpfad berücksichtigt spätere Renten und passive Einnahmen. Nach der ${formatEuro(forecast.protectedLiquidityReserve)} Reserve verbleiben ${formatEuro(forecast.capitalSurplusForGoal)} Kapitalüberschuss.` : `Nach der ${formatEuro(forecast.protectedLiquidityReserve)} Reserve verbleibt ein Kapitalüberschuss von ${formatEuro(forecast.capitalSurplusForGoal)}.`, className: "achieved" }
    : forecast.goalStatus === "depleted"
      ? { title: "Wunschbudget zunächst gedeckt, später entsteht eine Lücke", detail: shortfallAge == null ? "Das vorhandene Kapital reicht nicht für die gesamte Entnahmephase." : `Ab etwa ${shortfallAge.toFixed(1).replace(".", ",")} Jahren kann das Wunschbudget nicht mehr vollständig bereitgestellt werden.`, className: "depleted" }
      : { title: "Wunschbudget noch nicht finanzierbar", detail: `Für das Ziel fehlen zum Freiheitsbeginn ${formatEuro(forecast.capitalGapForGoal)} Kapital.`, className: "gap" };
  const monthlySolution = solution.additionalMonthlyNeeded == null
    ? `<strong>Kein Ansparzeitraum</strong><small>Der Freiheitsbeginn liegt bereits heute. Eine Monatsrate kann die Lücke vorher nicht mehr aufbauen.</small>`
    : `<strong>${formatEuro(solution.additionalMonthlyNeeded, true)} monatlich</strong><small>${solution.monthlySolutionFitsCashflow ? `Passt in den noch freien Haushaltsüberschuss von ${formatEuro(solution.freeMonthlyCashflow, true)}.` : `Übersteigt den noch freien Haushaltsüberschuss von ${formatEuro(solution.freeMonthlyCashflow, true)}.`}</small>`;
  const combinationCopy = Number(solution.combinationMonthly || 0) > 0
    ? `<strong>${formatEuro(solution.combinationOneTimeNow)} + ${formatEuro(solution.combinationMonthly, true)} mtl.</strong><small>Nutzt den verfügbaren Monatsüberschuss und schließt den Rest einmalig.</small>`
    : `<strong>${formatEuro(solution.additionalOneTimeNeededNow)}</strong><small>Ohne zusätzliche Monatsrate entspricht die Kombination der Einmallösung.</small>`;
  target.className = `panel forecast-goal-panel forecast-goal-${status.className}`;
  const basisLabel = forecast.goalUsesFutureIncome ? "Konstante Basisentnahme" : "Nachhaltig finanzierbar";
  const comparisonLabel = forecast.goalUsesFutureIncome ? "Startdifferenz zur Basis" : "Monatliche Ziellücke";
  const comparisonHint = forecast.goalUsesFutureIncome ? "Keine Versorgungslücke: spätere Einnahmen sind im Zielpfad berücksichtigt" : "Vergleich bei Freiheitsbeginn";
  const comparisonClass = forecast.goalUsesFutureIncome ? "" : forecast.incomeGapAtFreedom > 0 ? "negative-value" : "positive-value";
  target.innerHTML = `<div class="panel-heading"><div><p class="eyebrow">Zielprüfung &amp; Beratungsansatz</p><h2>Was fehlt bis zum Wunschbudget?</h2><p class="panel-lead">Wunsch, konstante Basisentnahme, spätere Einnahmen und konkrete Lückenschluss-Varianten werden getrennt ausgewiesen.</p></div><span class="goal-status-pill ${status.className}">${status.className === "achieved" ? "Ziel gedeckt" : "Handlungsbedarf"}</span></div><div class="goal-status-copy"><strong>${status.title}</strong><span>${status.detail}</span></div><div class="goal-kpi-grid"><div><span>Wunschbudget</span><strong>${formatEuro(forecast.desiredMonthlyBudget, true)}</strong><small>Gesamtbetrag pro Monat</small></div><div><span>${basisLabel}</span><strong>${formatEuro(forecast.sustainableMonthlyBudget, true)}</strong><small>${forecast.goalUsesFutureIncome ? "Gleichbleibend ohne spätere Einkommensstufen" : "Passive Einnahmen plus tragfähige Entnahme"}</small></div><div><span>${comparisonLabel}</span><strong class="${comparisonClass}">${forecast.incomeGapAtFreedom > 0 ? formatEuro(forecast.incomeGapAtFreedom, true) : "Keine"}</strong><small>${comparisonHint}</small></div><div><span>Zielkapital</span><strong>${formatEuro(forecast.requiredCapitalForGoal)}</strong><small>Vorhanden nach Reserve ${formatEuro(forecast.goalCapitalAtFreedom)}</small></div></div><div class="goal-capital-bridge"><div class="goal-capital-labels"><span>Zieldeckung Kapital</span><strong>${formatPercent(coverage)}</strong></div><div class="goal-capital-track"><i style="width:${coverageWidth}%"></i><b style="left:${coverageWidth}%"></b></div><div class="goal-capital-values"><span>Heute-Szenario ${formatEuro(forecast.goalCapitalAtFreedom)}</span><span>Ziel ${formatEuro(forecast.requiredCapitalForGoal)}</span></div></div><div class="solution-grid"><article class="solution-card"><span>Einmalig zusätzlich</span><strong>${forecast.capitalGapForGoal > 0 ? formatEuro(solution.additionalOneTimeNeededNow) : "Nicht erforderlich"}</strong><small>Heute anzulegen bei ${formatPercent(Number(solution.annualReturn || 0) * 100)} angenommener Ansparrendite (${escapeHtml(assetLabels[solution.targetType] || solution.targetType || "Anlageklasse")}).</small></article><article class="solution-card"><span>Monatlich zusätzlich</span>${forecast.capitalGapForGoal > 0 ? monthlySolution : `<strong>Nicht erforderlich</strong><small>Das Wunschbudget ist bereits vollständig finanziert.</small>`}</article><article class="solution-card recommended"><span>Kombination mit freiem Cashflow</span>${forecast.capitalGapForGoal > 0 ? combinationCopy : `<strong>${formatEuro(forecast.capitalSurplusForGoal)} Reserve</strong><small>Voraussichtlicher Kapitalüberschuss gegenüber dem Zielpfad.</small>`}</article></div><p class="calculation-basis"><strong>Berechnungsbasis:</strong> Wunschbudget ${formatEuro(forecast.desiredMonthlyBudget, true)} minus unabhängige Einnahmen ${formatEuro(forecast.independentIncomeAtFreedom, true)} = benötigte Entnahme ${formatEuro(forecast.desiredWithdrawalAtFreedom, true)}. Die konstante Basisentnahme beträgt ${formatEuro(forecast.affordableMonthlyWithdrawal, true)} über ${forecast.withdrawalYears} Jahre.${forecast.goalUsesFutureIncome ? " Der Zielpfad rechnet spätere Renten und passive Einnahmen monatsgenau ein; die Startdifferenz ist daher keine Versorgungslücke." : ""}</p>`;
  target.querySelector(".solution-grid")?.insertAdjacentHTML("beforebegin", `<div class="goal-capacity-strip"><div><span>Fresh Money einmalig geplant</span><strong>${formatEuro(solution.currentOneTimeFreshMoney || 0)}</strong></div><div><span>Fresh Money monatlich geplant</span><strong>${formatEuro(solution.currentMonthlyFreshMoney || 0, true)}</strong></div><div><span>Noch frei im Haushalt</span><strong>${formatEuro(solution.freeMonthlyCashflow || 0, true)}</strong></div></div>`);
}

function forecastCapitalAfterWithdrawal(entry, forecast) {
  const baselineCapital = Number(entry.availableCapitalRemaining ?? entry.withdrawableCapital ?? entry.liquidity ?? 0);
  if (Number(entry.monthIndex || 0) < Number(forecast.freedomMonth || 0)) return roundMoney(baselineCapital);
  const remainingCapital = forecast.withdrawalMode === "desired-budget" ? entry.goalCapitalRemaining : entry.withdrawalCapitalRemaining;
  return roundMoney(remainingCapital == null ? baselineCapital : Number(remainingCapital));
}

function renderForecast() {
  ensureForecastGoalInputs();
  const forecastPanel = document.querySelector('[data-panel="forecast"]');
  forecastPanel.querySelector(".slider-grid")?.remove();
  const assumptionGrid = document.getElementById("forecast-assumption-grid") || forecastPanel.querySelector("section.panel > .form-grid");
  assumptionGrid?.classList.add("forecast-assumption-grid");
  if (assumptionGrid && !document.getElementById("forecast-primary-settings")) {
    const disclosure = document.createElement("details");
    disclosure.id = "forecast-primary-settings";
    disclosure.className = "forecast-primary-settings settings-disclosure";
    const summary = document.createElement("summary");
    summary.id = "forecast-primary-settings-summary";
    const body = document.createElement("div");
    body.className = "forecast-primary-settings-body";
    assumptionGrid.parentElement.insertBefore(disclosure, assumptionGrid);
    disclosure.append(summary, body);
    body.appendChild(assumptionGrid);
    const actions = document.createElement("div");
    actions.className = "forecast-actions";
    const rentButton = forecastPanel.querySelector('[data-action="toggle-rent-settings"], [data-action="open-rente-settings"]');
    if (rentButton) actions.appendChild(rentButton);
    body.appendChild(actions);
  }
  const primarySummary = document.getElementById("forecast-primary-settings-summary");
  if (primarySummary) primarySummary.innerHTML = `<span>Planungsannahmen</span><small>${currentPlan.forecastSettings.withdrawalYears || 1} J. Entnahme · ${formatPercent(Number(currentPlan.forecastSettings.withdrawalInterestRate || 0) * 100)} Rendite · Prognose ${currentPlan.forecastSettings.forecastYear || new Date().getFullYear()}</small>`;
  if (assumptionGrid && !document.getElementById("forecast-input-guidance")) assumptionGrid.insertAdjacentHTML("afterend", `<p class="forecast-input-guidance" id="forecast-input-guidance"><strong>Direkte Eingabe:</strong> Werte im Zahlenfeld eintragen oder mit den Pfeiltasten fein verändern. Jede Änderung wird automatisch neu berechnet.</p>`);
  const rentButton = forecastPanel.querySelector('[data-action="toggle-rent-settings"]');
  if (rentButton) rentButton.dataset.action = "open-rente-settings";
  const returnSettings = document.getElementById("return-settings");
  if (returnSettings && !returnSettings.closest(".forecast-advanced-settings")) {
    const returnHeading = returnSettings.previousElementSibling;
    const optionStrip = returnSettings.nextElementSibling;
    const disclosure = document.createElement("details");
    disclosure.className = "forecast-advanced-settings settings-disclosure";
    disclosure.innerHTML = `<summary><span>Renditen & Anzeigeoptionen</span><small>Vermögensklassen, Flaggen und Detailtabelle</small></summary>`;
    returnHeading.parentElement.insertBefore(disclosure, returnHeading);
    disclosure.append(returnHeading, returnSettings, optionStrip);
  }
  if (!forecastPanel.querySelector('[data-action="open-fresh-money"]')) {
    const actions = forecastPanel.querySelector(".forecast-actions") || forecastPanel.querySelector('[data-action="open-rente-settings"]')?.parentElement;
    if (actions) actions.insertAdjacentHTML("beforeend", "<button class=\"secondary\" data-action=\"open-fresh-money\">Fresh Money eingeben</button>");
  }
  renderGoalPlanner();
  if (!document.getElementById("forecast-phase-panel")) forecastPanel.querySelector("#forecast-table-panel").insertAdjacentHTML("beforebegin", `<section class="panel" id="forecast-phase-panel"><div class="panel-heading"><div><p class="eyebrow">Anspar-, Entnahme-, Rentenphase</p><h2>Vermögen und Passiv-/Rentenverlauf</h2></div><div class="toolbar-actions"><button class="secondary" data-action="open-withdrawal-settings"></button><button class="secondary" data-action="export-forecast-csv">CSV Export</button><label class="switch-label"><input id="forecast-phase-include-properties" type="checkbox"> Immobilien &amp; Beteiligung</label></div></div><div id="forecast-phase-outcome"></div>${phaseNavigationMarkup("forecast")}<div class="simulation-grid phase-chart-grid"><section class="panel inset phase-chart-card"><h3>Vermögen</h3><div class="phase-chart" id="forecast-wealth-phase-chart"></div></section><section class="panel inset phase-chart-card"><h3>Passiv &amp; Rente (mtl.)</h3><div class="phase-chart passive" id="forecast-passive-phase-chart"></div></section></div></section>`);
  const withdrawalSettingsButton = document.querySelector('#forecast-phase-panel [data-action="open-withdrawal-settings"]');
  if (withdrawalSettingsButton) withdrawalSettingsButton.textContent = withdrawalSelectionLabel();
  const forecastTablePanel = document.getElementById("forecast-table-panel");
  if (!document.getElementById("forecast-table-options")) forecastTablePanel.querySelector(".panel-heading").insertAdjacentHTML("afterend", `<div class="forecast-table-options" id="forecast-table-options"><label>Zeitraum<select id="forecast-table-period"><option value="monthly">Monatlich</option><option value="yearly">Jährlich</option></select></label><label>Anzahl Jahre<input id="forecast-table-years" type="number" min="1" max="70" step="1"></label><span id="forecast-range-status" class="status"></span></div>`);
  document.getElementById("forecast-table-period").value = currentPlan.forecastSettings.tablePeriod;
  document.getElementById("forecast-table-years").value = currentPlan.forecastSettings.tableYears;
  const capitalAfterWithdrawalLabel = currentResult.forecast.withdrawalMode === "desired-budget" ? "Kapital nach Wunschentnahme" : "Kapital nach Entnahme";
  document.querySelector('[data-panel="forecast"] thead tr').innerHTML = `<th>Monat</th><th>Liquidität</th><th>FM Liquidität</th><th>Wertpapiere</th><th>FM Wertpapiere</th><th>Krypto</th><th>FM Krypto</th><th>Edelmetalle</th><th>FM Edelmetalle</th><th>Flexible Rente</th><th>FM Flexible Rente</th><th>Beteiligungen</th><th>Immobilien</th><th>Kum. Rentenbeiträge</th><th>FM Fix Rente</th><th>Nettovermögen ohne Entnahme</th><th>${capitalAfterWithdrawalLabel}</th><th>Max. Entnahme (${currentResult.forecast.withdrawalYears} J.)</th><th>Wunschbudget</th><th>Benötigte Entnahme</th><th>Tatsächlich verfügbar</th><th>Ziellücke</th><th>Einnahmen passiv</th><th>CF Immobilien</th><th>CF Beteiligungen</th><th>Renten</th><th>Renten bei Eintritt</th><th>Ausgaben</th><th>Ausgaben geschäftlich</th><th>Zins</th><th>Tilgung</th><th>Annuität</th><th>Überschuss mtl.</th><th>Fresh Money mtl.</th><th>Flags</th>`;
  const years = Math.min(Math.max(1, parseNumber(currentPlan.forecastSettings.tableYears)), currentResult.forecast.years);
  const period = currentPlan.forecastSettings.tablePeriod;
  const projectedRows = currentResult.forecast.monthly.slice(0, years * 12 + 1);
  const startRow = projectedRows[0];
  const monthlyRows = projectedRows;
  const rowsToRender = period === "yearly" ? [startRow, ...Array.from({ length: years }, (_, yearIndex) => {
    const yearRows = projectedRows.slice(yearIndex * 12, (yearIndex + 1) * 12);
    const last = projectedRows[(yearIndex + 1) * 12] || yearRows.at(-1) || startRow;
    const sumFields = ["cashflow", "passiveIncome", "pensionIncome", "propertyCashflow", "privateExpense", "businessExpense", "interest", "repayment", "annuity", "freshMoney"];
    const yearly = { ...last, monthIndex: (yearIndex + 1) * 12, flags: [...new Set(yearRows.flatMap((entry) => entry.flags))] };
    sumFields.forEach((field) => { yearly[field] = roundMoney(yearRows.reduce((sum, entry) => sum + Number(entry[field] || 0), 0)); });
    yearly.monthlyWithdrawal = roundMoney(yearRows.reduce((sum, entry) => sum + Number(entry.monthlyWithdrawal || 0), 0) / Math.max(yearRows.length, 1));
    ["desiredMonthlyBudget", "desiredWithdrawal", "goalAvailableIncome", "goalBudgetGap"].forEach((field) => { yearly[field] = roundMoney(yearRows.reduce((sum, entry) => sum + Number(entry[field] || 0), 0) / Math.max(yearRows.length, 1)); });
    yearly.pensionContributions = last.pensionContributions;
    return yearly;
  })] : monthlyRows;
  const rows = rowsToRender.map((entry) => {
    const label = period === "yearly" ? `${MONTH_NAMES[Math.max(0, Number(entry.calendarMonth || 1) - 1)]} ${entry.calendarYear}` : `${MONTH_NAMES[Math.max(0, Number(entry.calendarMonth || 1) - 1)]} ${entry.calendarYear}`;
    const categories = entry.categoryValues || {};
    const freshMoney = entry.freshMoneyByType || {};
    const flexiblePension = categories.flexiblePension || 0;
    const fixedPensionFreshMoney = Number(freshMoney.fixedPension || 0);
    const capitalAfterWithdrawal = forecastCapitalAfterWithdrawal(entry, currentResult.forecast);
    const flagBadges = (entry.flagDetails || []).map((flag) => `<span class="table-flag ${flag.colorToken === "red" ? "red" : "blue"}" title="${escapeHtml(flag.label)} · ${escapeHtml(formatEuro(flag.value, true))}">${escapeHtml(flag.label)}</span>`).join("") || (entry.flags || []).map((flag) => `<span class="table-flag ${String(flag).startsWith("red") ? "red" : "blue"}">${escapeHtml(flag)}</span>`).join("") || "–";
    return `<tr><td>${label}</td><td>${formatEuro(categories.liquidity ?? entry.liquidity)}</td><td>${formatEuro(freshMoney.liquidity || 0)}</td><td>${formatEuro(categories.security || 0)}</td><td>${formatEuro(freshMoney.security || 0)}</td><td>${formatEuro(categories.crypto || 0)}</td><td>${formatEuro(freshMoney.crypto || 0)}</td><td>${formatEuro(categories.preciousMetal || 0)}</td><td>${formatEuro(freshMoney.preciousMetal || 0)}</td><td>${formatEuro(flexiblePension)}</td><td>${formatEuro(freshMoney.pension || 0)}</td><td>${formatEuro(categories.participation || 0)}</td><td>${formatEuro(categories.property ?? entry.property)}</td><td>${formatEuro(entry.pensionContributions)}</td><td>${formatEuro(fixedPensionFreshMoney)}</td><td>${formatEuro(entry.netWorth)}</td><td class="forecast-capital-after-withdrawal">${formatEuro(capitalAfterWithdrawal)}</td><td>${formatEuro(entry.monthlyWithdrawal)}</td><td>${formatEuro(entry.desiredMonthlyBudget)}</td><td>${formatEuro(entry.desiredWithdrawal)}</td><td>${formatEuro(entry.goalAvailableIncome)}</td><td class="${Number(entry.goalBudgetGap || 0) > 0 ? "negative-value" : ""}">${formatEuro(entry.goalBudgetGap)}</td><td>${formatEuro(entry.passiveIncome)}</td><td>${formatEuro(entry.propertyCashflow)}</td><td>${formatEuro(entry.participationCashflow || 0)}</td><td>${formatEuro(entry.existingPensionIncome || 0)}</td><td>${formatEuro(entry.futurePensionIncome || 0)}</td><td>${formatEuro(-Math.abs(Number(entry.privateExpense || 0)))}</td><td>${formatEuro(-Math.abs(Number(entry.businessExpense || 0)))}</td><td>${formatEuro(entry.interest)}</td><td>${formatEuro(entry.repayment)}</td><td>${formatEuro(entry.annuity)}</td><td>${formatEuro(entry.cashflow)}</td><td>${formatEuro(entry.freshMoney)}</td><td class="forecast-flags-cell">${flagBadges}</td></tr>`;
  }).join("");
  document.getElementById("forecast-table-body").innerHTML = rows;
  document.getElementById("forecast-range-status").textContent = period === "yearly" ? `${years} Jahreswerte · ${projectedRows.length} Monate plus Start` : `Projektion über ${monthlyRows.length} Monate`;
  document.getElementById("flags").hidden = true;
  document.getElementById("flags").innerHTML = "";
  document.getElementById("forecast-table-panel").hidden = currentPlan.forecastSettings.showTable === false;
  document.getElementById("forecast-ignore-rent-expiry").checked = currentPlan.forecastSettings.ignoreRentExpiry === true;
  document.getElementById("forecast-ignore-rent-expiry-secondary").checked = currentPlan.forecastSettings.ignoreRentExpiry === true;
  document.getElementById("phase-include-properties-secondary").checked = currentPlan.forecastSettings.includeProperties !== false;
  document.getElementById("pension-entry-age").value = currentPlan.forecastSettings.pensionSettings.entryAge;
  document.getElementById("pension-monthly-income").value = currentPlan.forecastSettings.pensionSettings.monthlyIncome;
  document.getElementById("fixed-pension-income").value = currentPlan.forecastSettings.pensionSettings.fixedIncome;
  if (!document.getElementById("pension-monthly-contribution")) document.querySelector("#rent-settings-panel .form-grid").insertAdjacentHTML("beforeend", `<label>Monatlicher Rentenbeitrag<input id="pension-monthly-contribution" type="number" min="0" step="50"></label>`);
  document.getElementById("pension-monthly-contribution").value = currentPlan.forecastSettings.pensionSettings.monthlyContribution;
  if (!document.getElementById("pension-status")) document.getElementById("rent-settings-panel").insertAdjacentHTML("beforeend", `<p id="pension-status" class="status"></p>`);
  const pensionStatus = currentResult.forecast.pension;
  document.getElementById("pension-status").textContent = pensionStatus.entryMonth == null ? "Rentenbeginn kann ohne Geburtsdatum nicht automatisch eingeordnet werden." : `Aktuelles Alter ${pensionStatus.currentAge} · Eintritt mit ${pensionStatus.entryAge} · Beginn in ${pensionStatus.entryMonth} Monaten · Beitrag ${formatEuro(pensionStatus.monthlyContribution)} mtl.`;
  const settings = currentPlan.forecastSettings.annualReturns || {};
  document.getElementById("return-settings").innerHTML = assetTypes.map((type) => `<label><span class="return-label"><i class="legend-dot ${type}"></i>${assetLabels[type]}</span><input data-return-type="${type}" type="number" step="0.1" value="${roundMoney(Number(settings[type] || 0) * 100)}"></label>`).join("");
  document.getElementById("forecast-phase-include-properties").checked = currentPlan.forecastSettings.includeProperties !== false;
  renderPhasePair("forecast");
}

function renderSimulation() {
  const monthIndex = Math.min(11, Math.max(0, Number(currentPlan.forecastSettings.fidMonth || 0)));
  document.getElementById("fid-month").value = String(monthIndex);
  const components = [
    { label: "Aus Vermögen", value: currentResult.forecast.monthlyWithdrawal, kind: "positive" },
    { label: "CF. Immobilien", value: currentResult.properties.propertyCashflow, kind: "positive" },
    { label: "Ausgaben", value: -Number(currentResult.cashflow.privateExpenses || 0), kind: "negative" }
  ];
  if (currentResult.forecast.fidComponents) {
    components.length = 0;
    currentResult.forecast.fidComponents.filter((component) => component.enabled).forEach((component) => components.push({ label: component.label, value: component.value, kind: component.value < 0 ? "negative" : "positive" }));
  }
  const maximum = Math.max(...components.map((component) => Math.abs(component.value)), 1);
  const positiveFid = components.filter((component) => component.value > 0).reduce((total, component) => total + Number(component.value || 0), 0);
  const negativeFid = Math.abs(components.filter((component) => component.value < 0).reduce((total, component) => total + Number(component.value || 0), 0));
  const fidCoverage = negativeFid ? (positiveFid / negativeFid) * 100 : 100;
  const fidRing = document.getElementById("fid-score-ring");
  fidRing.style.background = `conic-gradient(${currentResult.forecast.fidRaw >= 0 ? "#3f8d4c" : "#d39a20"} 0 ${Math.min(100, Math.max(0, fidCoverage))}%, #e4eaf1 ${Math.min(100, Math.max(0, fidCoverage))}% 100%)`;
  setText("fid-coverage", `${Math.round(fidCoverage)} %`);
  setText("fid-coverage-gap", currentResult.forecast.fidRaw >= 0 ? `Überschuss ${formatEuro(currentResult.forecast.fidRaw, true)}` : `Monatliche Lücke ${formatEuro(Math.abs(currentResult.forecast.fidRaw), true)}`);
  const fidStatusPill = document.getElementById("fid-status-pill");
  fidStatusPill.textContent = currentResult.forecast.fidRaw >= 0 ? "Ziel rechnerisch gedeckt" : "Ziel noch nicht gedeckt";
  fidStatusPill.className = `fid-status-pill ${currentResult.forecast.fidRaw >= 0 ? "covered" : "gap"}`;
  document.getElementById("fid-bars").innerHTML = signedBarChart(components, { ariaLabel: "Positive und negative Komponenten des monatlichen FID-Cashflows" });
  setText("fid-visual-total", formatEuro(currentResult.forecast.fidRaw, true));
  const distribution = Object.entries(currentResult.forecast.categoriesAtFreedom || currentResult.balance.byType).filter(([, value]) => Number(value || 0) > 0).map(([type, value]) => ({ type, value: Number(value) }));
  const distributionTotal = distribution.reduce((total, entry) => total + entry.value, 0);
  const colors = { property: "#a6c99b", liquidity: "#c6dce8", security: "#5d8fb0", crypto: "#dba754", preciousMetal: "#e2c05a", pension: "#7aa88d", participation: "#46515d" };
  let gradientOffset = 0;
  const gradientParts = distribution.map((entry) => { const start = gradientOffset; gradientOffset += distributionTotal ? (entry.value / distributionTotal) * 100 : 0; return `${colors[entry.type] || "#94a3b8"} ${start}% ${gradientOffset}%`; });
  document.getElementById("future-networth-donut").style.background = `conic-gradient(${gradientParts.join(",") || "#e7edf5 0 100%"})`;
  document.querySelector("#future-networth-donut strong").textContent = formatEuro(distributionTotal);
  document.getElementById("future-distribution").innerHTML = distribution.map((entry) => `<div class="distribution-row"><span><i style="background:${colors[entry.type] || "#94a3b8"}"></i>${assetLabels[entry.type] || entry.type}</span><b>${formatPercent(distributionTotal ? (entry.value / distributionTotal) * 100 : 0)} ${formatEuro(entry.value)}</b></div>`).join("") || "<p>Keine Verteilung vorhanden</p>";
  const simulationPhaseGrid = document.getElementById("wealth-phase-chart").closest(".simulation-grid");
  simulationPhaseGrid?.classList.add("phase-chart-grid");
  simulationPhaseGrid?.querySelectorAll(":scope > .panel").forEach((panel) => panel.classList.add("phase-chart-card"));
  if (!document.getElementById("phase-time-navigation")) document.getElementById("wealth-phase-chart").closest(".simulation-grid").insertAdjacentHTML("beforebegin", phaseNavigationMarkup("simulation"));
  if (!document.getElementById("simulation-phase-outcome")) document.getElementById("phase-time-navigation").insertAdjacentHTML("beforebegin", `<div id="simulation-phase-outcome"></div>`);
  renderPhasePair("simulation");
  document.getElementById("simulation-flags").hidden = document.getElementById("forecast-show-detail-flags").checked === false;
  document.getElementById("simulation-flags").innerHTML = components.map((component) => `<div class="flag ${component.kind === "negative" ? "red" : "green"}"><span>${component.kind === "negative" ? "Rote Flagge" : "Grüne Flagge"}</span><strong>${component.label}</strong><b>${formatEuro(component.value, true)}</b></div>`).join("");
}

function phaseChartSvg(rows, mode, selectedIndex, currentAge) {
  const width = 960;
  const height = mode === "wealth" ? 340 : 300;
  const padding = { top: 30, right: 26, bottom: 48, left: 86 };
  const forecast = currentResult.forecast;
  const freedomMonth = Math.max(0, Number(forecast.freedomMonth || 0));
  const maximumAge = Math.max(90, currentAge + Number(rows.at(-1)?.monthIndex || rows.length || 1) / 12, Number(forecast.pension.entryAge || currentAge), currentAge + 1);
  const configuredFreedomAge = Number(forecast.financialFreedomAge);
  const freedomAge = Number.isFinite(configuredFreedomAge) ? Math.min(maximumAge, Math.max(currentAge, configuredFreedomAge)) : currentAge;
  const pensionAge = Math.min(maximumAge, Math.max(currentAge, Number(forecast.pension.entryAge || 67)));
  const capitalTypes = Array.isArray(forecast.capitalTypes) && forecast.capitalTypes.length ? forecast.capitalTypes : ["liquidity", "security", "preciousMetal"];
  const categoryValue = (entry, type) => Number(entry.categoryValues?.[type] || 0) + Number(entry.freshMoneyByType?.[type] || 0);
  const capitalValue = (entry) => capitalTypes.reduce((total, type) => total + categoryValue(entry, type), 0);
  const passiveValue = (entry) => Number(entry.passiveIncome || 0) + Number(entry.propertyCashflow || 0) + Number(entry.participationCashflow || 0);
  const pensionValue = (entry) => Number(entry.pensionIncome || 0);
  const valueFor = (entry) => {
    if (mode === "passive") return Number(entry.goalAvailableIncome ?? (passiveValue(entry) + pensionValue(entry)));
    return Number(entry.monthIndex || 0) < freedomMonth ? capitalValue(entry) : Number(entry.goalCapitalBalance ?? entry.withdrawalPlanBalance ?? entry.availableCapitalRemaining ?? 0);
  };
  const chartEntries = rows.map((entry) => ({ ...entry, age: currentAge + Number(entry.monthIndex || 0) / 12 }));
  const accumulationEntries = chartEntries.filter((entry) => Number(entry.monthIndex || 0) <= freedomMonth);
  const withdrawalEntries = chartEntries.filter((entry) => Number(entry.monthIndex || 0) >= freedomMonth);
  const values = chartEntries.map((entry) => valueFor(entry));
  const accumulationTotals = accumulationEntries.map((entry) => capitalValue(entry));
  const displayCapitalMaximum = Math.max(0, ...chartEntries.map((entry) => Number(entry.availableCapitalRemaining || 0)));
  const goalCapitalMaximum = Math.max(0, ...chartEntries.map((entry) => Number(entry.requiredGoalCapital || 0)));
  const desiredBudgetMaximum = Math.max(0, ...chartEntries.map((entry) => Number(entry.desiredMonthlyBudget || 0)));
  const rawMaximum = mode === "wealth" ? Math.max(0, ...values, ...accumulationTotals, displayCapitalMaximum, goalCapitalMaximum) : Math.max(0, ...values, desiredBudgetMaximum);
  const hasMeaningfulValues = rawMaximum > 0.005;
  const maximum = hasMeaningfulValues ? rawMaximum * 1.2 : 1;
  const minimum = 0;
  const range = Math.max(maximum - minimum, 1);
  const x = (age) => padding.left + ((Math.min(maximumAge, Math.max(currentAge, age)) - currentAge) / Math.max(maximumAge - currentAge, 1)) * (width - padding.left - padding.right);
  const y = (value) => padding.top + ((maximum - Number(value || 0)) / range) * (height - padding.top - padding.bottom);
  const zeroY = y(0);
  const magnitude = hasMeaningfulValues ? Math.pow(10, Math.floor(Math.log10(rawMaximum)) - 1) : 1;
  const interval = hasMeaningfulValues ? Math.max(magnitude, Math.round((rawMaximum / 3) / magnitude) * magnitude) : 1;
  const ticks = hasMeaningfulValues ? [maximum, interval * 3, interval * 2, interval, 0].filter((value, index, all) => value <= maximum + 0.01 && all.findIndex((candidate) => Math.abs(candidate - value) < 0.01) === index) : [0];
  const phaseAxisLabel = (value) => `${new Intl.NumberFormat("de-DE", { maximumFractionDigits: Math.abs(value) < 10 ? 1 : 0 }).format(value)} €`;
  const grid = ticks.map((value) => `<line x1="${padding.left}" y1="${y(value)}" x2="${width - padding.right}" y2="${y(value)}" class="chart-grid-line"></line><text x="${padding.left - 10}" y="${y(value) + 4}" text-anchor="end" class="chart-axis-label">${phaseAxisLabel(value)}</text>`).join("");
  const firstAgeTick = Math.ceil(currentAge / 5) * 5;
  const markerAges = [Math.round(freedomAge), Math.round(pensionAge)];
  const ageTicks = Array.from({ length: Math.floor((maximumAge - firstAgeTick) / 5) + 1 }, (_, index) => firstAgeTick + index * 5).filter((age) => age >= currentAge && age <= maximumAge && !markerAges.includes(Math.round(age))).map((age) => `<text x="${x(age)}" y="${height - 14}" text-anchor="middle" class="chart-axis-label">${Math.round(age)}</text>`).join("");
  const selected = rows[Math.min(Math.max(Number(selectedIndex || 0), 0), Math.max(rows.length - 1, 0))];
  const selectedAge = selected ? currentAge + Number(selected.monthIndex || 0) / 12 : currentAge;
  const selectedValue = selected ? valueFor(selected) : 0;
  const areaBetween = (entries, lowerValues, upperValues, className, fill, stroke = "none") => {
    if (!entries.length) return "";
    const upper = entries.map((entry, index) => `${x(entry.age)},${y(upperValues[index])}`);
    const lower = entries.map((entry, index) => `${x(entry.age)},${y(lowerValues[index])}`).reverse();
    const path = `M ${upper.join(" L ")} L ${lower.join(" L ")} Z`;
    return `<path d="${path}" fill="${fill}" stroke="${stroke}" class="phase-series ${className}"></path>`;
  };
  const lineSeries = (entries, seriesValues, className) => entries.length ? `<polyline points="${entries.map((entry, index) => `${x(entry.age)},${y(seriesValues[index])}`).join(" ")}" class="phase-goal-line ${className}"></polyline>` : "";
  const seriesDefinitions = [
    { type: "pension", label: "Flexible Rente", color: "#f48e08" },
    { type: "flexiblePension", label: "Flexible Rente", color: "#f48e08" },
    { type: "preciousMetal", label: "Edelmetalle", color: "#ffcf54" },
    { type: "crypto", label: "Krypto", color: "#7696AD" },
    { type: "security", label: "Wertpapiere", color: "#3b698b" },
    { type: "liquidity", label: "Liquidität", color: "#D2E6F0" },
    { type: "participation", label: "Beteiligungen", color: "#626c76" },
    { type: "property", label: "Immobilien", color: "#a6c99b" }
  ];
  capitalTypes.forEach((type) => {
    if (!seriesDefinitions.some((entry) => entry.type === type)) seriesDefinitions.push({ type, label: assetLabels[type] || type, color: "#94a3b8" });
  });
  const activeCapitalSeries = seriesDefinitions.filter((definition) => capitalTypes.includes(definition.type) && accumulationEntries.some((entry) => categoryValue(entry, definition.type) > 0.005));
  let accumulationPaths = "";
  let cumulativeValues = accumulationEntries.map(() => 0);
  if (mode === "wealth") {
    activeCapitalSeries.forEach((definition) => {
      const lowerValues = [...cumulativeValues];
      cumulativeValues = accumulationEntries.map((entry, index) => lowerValues[index] + categoryValue(entry, definition.type));
      accumulationPaths += areaBetween(accumulationEntries, lowerValues, cumulativeValues, `phase-capital-${definition.type}`, definition.color);
    });
  }
  const withdrawalValues = withdrawalEntries.map((entry) => Math.max(0, Number(entry.goalCapitalBalance ?? entry.withdrawalPlanBalance ?? 0)));
  const automaticWithdrawalValues = withdrawalEntries.map((entry) => Math.max(0, Number(entry.withdrawalPlanBalance || 0)));
  const requiredGoalValues = withdrawalEntries.map((entry) => Math.max(0, Number(entry.requiredGoalCapital || 0)));
  const withdrawalFill = forecast.goalStatus === "achieved" ? "#8fca96" : "#e5a5a5";
  const withdrawalPaths = mode === "wealth" && withdrawalEntries.length
    ? `${areaBetween(withdrawalEntries, withdrawalEntries.map(() => 0), withdrawalValues, "phase-withdrawal-plan phase-wish-plan", withdrawalFill)}${lineSeries(withdrawalEntries, requiredGoalValues, "phase-goal-target")}${lineSeries(withdrawalEntries, automaticWithdrawalValues, "phase-automatic-withdrawal")}`
    : "";
  const passiveLower = chartEntries.map(() => 0);
  const passiveUpper = chartEntries.map((entry) => Math.max(0, passiveValue(entry)));
  const pensionUpper = chartEntries.map((entry, index) => passiveUpper[index] + Math.max(0, pensionValue(entry)));
  const goalIncomeEntries = chartEntries.filter((entry) => Number(entry.monthIndex || 0) >= freedomMonth && Number(entry.monthIndex || 0) <= Number(forecast.withdrawalEndMonth || 0));
  const desiredBudgetValues = goalIncomeEntries.map((entry) => Math.max(0, Number(entry.desiredMonthlyBudget || 0)));
  const availableGoalIncomeValues = goalIncomeEntries.map((entry) => Math.max(0, Number(entry.goalAvailableIncome || 0)));
  const passivePaths = mode === "passive"
    ? `${passiveUpper.some((value) => value > 0.005) ? areaBetween(chartEntries, passiveLower, passiveUpper, "phase-passive-income", "#7aa88d") : ""}${pensionUpper.some((value, index) => value - passiveUpper[index] > 0.005) ? areaBetween(chartEntries, passiveUpper, pensionUpper, "phase-pension-income", "#FFA726") : ""}${lineSeries(goalIncomeEntries, desiredBudgetValues, "phase-budget-target")}${lineSeries(goalIncomeEntries, availableGoalIncomeValues, "phase-budget-available")}`
    : "";
  const marker = (age, key, className, label, value, color) => {
    const markerX = x(age);
    const roundedAge = Math.round(age);
    return `<g class="phase-drag-marker ${className}" data-drag-marker="${key}" data-marker-age="${age}" tabindex="0" role="slider" aria-label="${escapeHtml(label)}" aria-valuemin="${currentAge}" aria-valuemax="${maximumAge}" aria-valuenow="${roundedAge}" aria-valuetext="${roundedAge} Jahre"><line x1="${markerX}" y1="${padding.top - 9}" x2="${markerX}" y2="${zeroY}" class="phase-marker ${className}" style="stroke:${color}"></line><path d="M ${markerX} ${padding.top - 10} L ${markerX + 28} ${padding.top - 10} L ${markerX + 22} ${padding.top - 2} L ${markerX + 28} ${padding.top + 6} L ${markerX} ${padding.top + 6} Z" class="phase-flag" style="fill:${color}"></path><circle cx="${markerX}" cy="${zeroY}" r="12" class="phase-marker-handle" style="fill:#ffffff;stroke:${color}"></circle><text x="${markerX}" y="${zeroY + 4}" text-anchor="middle" class="phase-marker-age" style="fill:${color}">${roundedAge}</text><title>${escapeHtml(label + " · " + formatEuro(value, true))}</title></g>`;
  };
  const shortfallAge = forecast.firstShortfallMonth == null ? null : currentAge + Number(forecast.firstShortfallMonth) / 12;
  const shortfallOverlay = mode === "wealth" && shortfallAge != null ? `<rect x="${x(shortfallAge)}" y="${padding.top}" width="${Math.max(0, x(maximumAge) - x(shortfallAge))}" height="${height - padding.top - padding.bottom}" class="phase-shortfall-band"></rect><line x1="${x(shortfallAge)}" y1="${padding.top}" x2="${x(shortfallAge)}" y2="${height - padding.bottom}" class="phase-shortfall-line"></line><text x="${Math.min(width - 104, x(shortfallAge) + 7)}" y="${padding.top + 34}" class="phase-shortfall-label">Kapitalengpass</text>` : "";
  const selectedMarker = Number(selectedIndex || 0) > 0 ? `<line x1="${x(selectedAge)}" y1="${padding.top}" x2="${x(selectedAge)}" y2="${zeroY}" class="phase-marker selected"></line><circle cx="${x(selectedAge)}" cy="${y(selectedValue)}" r="5" class="phase-point selected" data-phase-point="${Number(selectedIndex || 0)}"><title>${escapeHtml(phaseLabel(selected?.phase) + " · " + formatEuro(selectedValue, true))}</title></circle>` : "";
  const showFreedomMarker = currentPlan.forecastSettings.showBlue !== false;
  const showPensionMarker = currentPlan.forecastSettings.showRed !== false;
  const markers = (showFreedomMarker ? marker(freedomAge, "freedom", "current", "Finanzielle Freiheit", forecast.desiredWithdrawalAtFreedom ?? forecast.monthlyWithdrawal, "#2196F3") : "") + (showPensionMarker ? marker(pensionAge, "pension", "pension", "Rente", Number(forecast.pension.monthlyIncome || 0) + Number(forecast.pension.fixedIncome || 0), "#D84315") : "") + selectedMarker;
  const legendValue = mode === "wealth" ? "Kapital für Wunschbudget" : "Verfügbares Budget";
  const emptyNote = mode === "passive" && !hasMeaningfulValues ? `<div class="phase-empty-note">Noch keine passiven Einkünfte oder Rentenzahlungen hinterlegt.</div>` : "";
  const seriesLegend = mode === "wealth"
    ? `${activeCapitalSeries.map((definition) => `<span><i class="phase-series-swatch" style="background:${definition.color}"></i>${escapeHtml(definition.label)}</span>`).join("")}<span><i class="phase-series-swatch wish"></i>Heute-Szenario</span><span><i class="phase-series-swatch target"></i>Erforderlicher Zielpfad</span><span><i class="phase-series-swatch automatic"></i>Maximal-Entnahme</span>`
    : `${passiveUpper.some((value) => value > 0.005) ? `<span><i class="phase-series-swatch" style="background:#7aa88d"></i>Passive Einnahmen</span>` : ""}${pensionUpper.some((value, index) => value - passiveUpper[index] > 0.005) ? `<span><i class="phase-series-swatch" style="background:#FFA726"></i>Rente</span>` : ""}<span><i class="phase-series-swatch budget-target"></i>Wunschbudget</span><span><i class="phase-series-swatch budget-available"></i>Tatsächlich verfügbar</span>`;
  const markerExplanation = [showFreedomMarker ? `<span><i class="freedom"></i><strong>Blaue Flagge:</strong> Beginn der finanziellen Freiheit – ziehbar oder per Pfeiltasten.</span>` : "", showPensionMarker ? `<span><i class="pension"></i><strong>Rote Flagge:</strong> Rentenbeginn – ziehbar oder per Pfeiltasten.</span>` : ""].join("");
  return `<div class="phase-visual"><svg class="phase-svg" data-phase-svg data-current-age="${currentAge}" data-max-age="${maximumAge}" data-chart-width="${width}" data-left-padding="${padding.left}" data-right-padding="${padding.right}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${mode === "wealth" ? "Vermögen und Entnahmeplan nach Lebensalter" : "Passiver Cashflow und Rente nach Lebensalter"}">${grid}<line x1="${padding.left}" y1="${zeroY}" x2="${width - padding.right}" y2="${zeroY}" class="chart-zero-line"></line>${mode === "wealth" ? accumulationPaths + withdrawalPaths : passivePaths}${shortfallOverlay}${markers}${ageTicks}</svg>${emptyNote}<div class="phase-chart-legend phase-chart-legend-rich">${seriesLegend}<span class="phase-selected">${phaseLabel(selected?.phase)} · ${selectedAge.toFixed(1).replace(".", ",")} J. · ${legendValue} ${formatEuro(selectedValue, true)}</span></div>${markerExplanation ? `<div class="phase-marker-explanation">${markerExplanation}</div>` : ""}</div>`;
}

function renderCustomer() {
  const displayName = currentPlan.customer.displayName || "Fiktiver Testfall";
  const nameParts = displayName.trim().split(/\s+/).filter(Boolean);
  const initials = nameParts.slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "FT";
  const forecastYear = Number(String(currentPlan.forecastSettings.projectionStartDate || "").slice(0, 4) || new Date().getFullYear());
  const birthYear = Number(String(currentPlan.customer.birthDate || "").slice(0, 4));
  const age = Number.isFinite(birthYear) && birthYear > 1900 ? `${Math.max(0, forecastYear - birthYear)} Jahre` : "–";
  const updatedAt = currentPlan.updatedAt ? new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short" }).format(new Date(currentPlan.updatedAt)) : "Noch nicht gespeichert";
  document.getElementById("customer-display-name").value = displayName;
  document.getElementById("customer-first-name").value = currentPlan.customer.firstName || "";
  document.getElementById("customer-last-name").value = currentPlan.customer.lastName || "";
  document.getElementById("customer-email").value = currentPlan.customer.email || "";
  document.getElementById("customer-birth-date").value = currentPlan.customer.birthDate || "";
  document.getElementById("customer-case-label").value = currentPlan.customer.caseLabel || "";
  setText("customer-avatar", initials);
  setText("customer-profile-name", displayName);
  setText("customer-profile-case", currentPlan.customer.caseLabel || "Fiktive Arbeitskopie");
  setText("customer-age", age);
  setText("customer-version-card", `v${currentPlan.versionNumber}`);
  setText("customer-updated-at", updatedAt);
  setText("print-customer-name", displayName);
  setText("print-customer-case", currentPlan.customer.caseLabel || "Fiktive Arbeitskopie");
  setText("print-version", `Version ${currentPlan.versionNumber}`);
  setText("export-version-status", `v${currentPlan.versionNumber}`);
  const partnerPanel = document.getElementById("partner-panel");
  if (partnerPanel) {
    const partner = currentPlan.customer.partner;
    partnerPanel.innerHTML = partner ? `<div class="panel-heading"><div><p class="eyebrow">Zweite Person</p><h3>Partnerdaten</h3></div><button class="danger-quiet" data-action="remove-partner">Partner entfernen</button></div><div class="form-grid"><label>Vorname<input data-partner-field="firstName" value="${escapeHtml(partner.firstName || "")}"></label><label>Nachname<input data-partner-field="lastName" value="${escapeHtml(partner.lastName || "")}"></label><label>E-Mail<input data-partner-field="email" type="email" value="${escapeHtml(partner.email || "")}" placeholder="fiktiv@example.invalid"></label><label>Geburtsdatum<input data-partner-field="birthDate" type="date" value="${escapeHtml(partner.birthDate || "")}"></label></div>` : `<div class="empty-partner"><div><strong>Keine zweite Person erfasst</strong><p>Eine fiktive Partnerperson kann für gemeinsame Planungen ergänzt werden.</p></div><button data-action="add-partner">Partner hinzufügen</button></div>`;
  }
}

function renderCustomers() {
  const body = document.getElementById("customer-directory-body");
  if (!body) return;
  const search = String(document.getElementById("customer-search")?.value || document.getElementById("global-customer-search")?.value || "").trim().toLowerCase();
  const rows = caseRecords.map((record) => {
    const plan = normalizePlan(record.id === currentPlan.caseVersionId ? currentPlan : record.plan);
    const result = calculatePlan(plan);
    return {
      id: record.id,
      name: plan.customer.displayName || "Fiktiver Testfall",
      profile: plan.customer.caseLabel || "Fiktive Arbeitskopie",
      income: Number(result.cashflow.monthly[0]?.grossIncome || 0),
      netWorth: Number(result.balance.netWorth || 0),
      cashflow: Number(result.cashflow.averageCashflow || 0),
      assets: plan.assets.filter((asset) => Number(asset.currentValue || 0) > 0).length,
      notes: plan.notes.length,
      alarms: plan.notes.filter((note) => note.priority === "alarm").length,
      createdAt: record.createdAt,
      updated: record.updatedAt ? new Date(record.updatedAt).getTime() : 0,
      archived: record.archived === true,
      active: record.id === currentPlan.caseVersionId
    };
  }).filter((row) => {
    const matchesFilter = customerDirectoryFilter === "archived" ? row.archived : customerDirectoryFilter === "all" ? true : !row.archived;
    const haystack = `${row.name} ${row.profile}`.toLowerCase();
    return matchesFilter && (!search || haystack.includes(search));
  });
  rows.sort((first, second) => customerDirectorySort === "name" ? first.name.localeCompare(second.name) : customerDirectorySort === "netWorth" ? second.netWorth - first.netWorth : customerDirectorySort === "cashflow" ? second.cashflow - first.cashflow : second.updated - first.updated);
  body.innerHTML = rows.map((entry) => `<tr class="${entry.active ? "active-record" : ""} ${entry.archived ? "archived-record" : ""}"><td><strong>${escapeHtml(entry.name)}</strong><small>${escapeHtml(entry.profile)}</small></td><td>${entry.archived ? "Archiviert" : entry.active ? "Geöffnet" : "Fiktiver Testfall"}</td><td>${formatEuro(entry.income)}</td><td>${formatEuro(entry.netWorth)}</td><td>${formatEuro(entry.cashflow)}</td><td>${entry.assets}</td><td>${entry.notes}</td><td>${entry.alarms}</td><td>${escapeHtml(formatDateTime(entry.createdAt, "–"))}</td><td><div class="row-actions"><button data-open-case="${escapeHtml(entry.id)}">Öffnen</button><button class="secondary" data-duplicate-case="${escapeHtml(entry.id)}">Kopieren</button><button class="secondary" data-archive-case="${escapeHtml(entry.id)}">${entry.archived ? "Aktivieren" : "Archivieren"}</button></div></td></tr>`).join("") || "<tr><td colspan=\"10\">Keine passenden fiktiven Kunden gefunden.</td></tr>";
  document.querySelectorAll("[data-customer-filter]").forEach((button) => button.classList.toggle("active", button.dataset.customerFilter === customerDirectoryFilter));
  setText("customer-count", String(caseRecords.filter((record) => !record.archived).length));
}

const infoTexts = {
  wealth: ["Vermögensstruktur", "Die Verteilung gruppiert die erfassten Bestände nach Anlageklasse. Der Anteil wird aus dem Bruttovermögen berechnet; Kredite werden separat als Abzüge ausgewiesen."],
  forecast: ["Hochrechnung", "Die Projektion prüft ein frei wählbares Wunschbudget gegen unabhängige Einnahmen und verfügbares Kapital. Sie weist Ziellücke, Kapitalreichweite sowie eine zusätzliche Einmal- oder Monatsanlage aus und rechnet Bestände, Renditen, Fresh Money, Renteneintritte und Kreditraten monatlich fort."],
  fid: ["FID Score", "Der Financial Independence Score bündelt monatliche Entnahmen aus Vermögen, passive Cashflows und Ausgaben. Die Werte sind Planungsannahmen, keine Steuer- oder Anlageberatung."],
  table: ["Monatliche Projektion", "Jede Tabellenzeile entspricht einem Forecast-Monat. Die Detailspalten zeigen Bestände je Anlageklasse, Fresh Money, Einnahmen, Ausgaben, Zins, Tilgung und die resultierenden Flags."],
  flags: ["Verschiebbare Marker", "Die blaue Linie markiert den frei wählbaren Startpunkt der finanziellen Freiheit. Die orange Linie markiert den Renteneintritt. Ziehe eine Linie horizontal, um die Annahme zu ändern und die Berechnung neu zu projizieren."],
  "future-wealth": ["Zukünftiges Gesamtvermögen", "Die Verteilung zeigt den simulierten Bestand am Ende der gewählten Projektion. Immobilien und Beteiligungen können über die Option ein- oder ausgeschlossen werden."]
};

function toggleInfoPopover(button) {
  const existing = document.getElementById("info-popover");
  if (existing && existing.dataset.infoKey === button.dataset.infoKey) { existing.remove(); return; }
  existing?.remove();
  const content = infoTexts[button.dataset.infoKey] || ["Information", "Keine zusätzliche Information hinterlegt."];
  const popover = document.createElement("aside");
  popover.id = "info-popover";
  popover.className = "info-popover";
  popover.dataset.infoKey = button.dataset.infoKey;
  popover.innerHTML = "<strong>" + escapeHtml(content[0]) + "</strong><p>" + escapeHtml(content[1]) + "</p><button class=\"secondary\" data-info-close>Schließen</button>";
  document.body.appendChild(popover);
  const rect = button.getBoundingClientRect();
  popover.style.left = Math.min(Math.max(12, rect.left), window.innerWidth - 332) + "px";
  popover.style.top = Math.min(rect.bottom + 8, window.innerHeight - 180) + "px";
}

function closeModal(id) { document.getElementById(id)?.remove(); }

function updateIncomeScheduleModal() {
  const frequencySelect = document.getElementById("income-schedule-frequency");
  if (!frequencySelect) return;
  const frequency = frequencySelect.value;
  const startSelect = document.getElementById("income-schedule-start");
  const endSelect = document.getElementById("income-schedule-end");
  const amountInput = document.getElementById("income-schedule-amount");
  const custom = frequency === "custom";
  const singleMonth = ["oneTime", "yearly"].includes(frequency);
  amountInput.disabled = custom;
  startSelect.disabled = custom;
  endSelect.disabled = custom || singleMonth;
  if (!custom && Number(endSelect.value) < Number(startSelect.value)) endSelect.value = startSelect.value;
  if (singleMonth) endSelect.value = startSelect.value;
  const hint = document.getElementById("income-schedule-modal-hint");
  hint.textContent = custom ? "Die individuell gepflegte Monatsreihe bleibt unverändert." : `${householdScheduleLabel({ frequency, startMonth: Number(startSelect.value), endMonth: Number(endSelect.value) })} wird mit dem angegebenen Betrag neu aufgebaut und sofort verrechnet.`;
}

function openIncomeScheduleEditor(lineId) {
  const line = getLine(lineId);
  if (!line) return;
  closeModal("income-schedule-modal");
  const schedule = normalizeHouseholdSchedule(line);
  const firstAmount = (line.monthly || []).find((value) => Number(value) !== 0) || 0;
  const frequencyOptions = [{ id: "custom", label: "Individuell – Monatswerte behalten" }, ...HOUSEHOLD_FREQUENCIES].map((entry) => `<option value="${entry.id}" ${schedule.frequency === entry.id ? "selected" : ""}>${entry.label}</option>`).join("");
  const monthOptions = (selectedMonth) => MONTH_NAMES.map((month, monthIndex) => `<option value="${monthIndex}" ${monthIndex === selectedMonth ? "selected" : ""}>${month}</option>`).join("");
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="income-schedule-modal"><section class="modal-card compact-modal" role="dialog" aria-modal="true" aria-labelledby="income-schedule-title"><div class="panel-heading"><div><p class="eyebrow">Haushaltsbuch</p><h2 id="income-schedule-title">Rhythmus für ${escapeHtml(line.label)}</h2><p class="panel-lead">Betrag und Rhythmus werden direkt in allen Auswertungen aktualisiert.</p></div><button class="icon-button modal-close" data-action="income-schedule-cancel" aria-label="Schließen">×</button></div><div class="form-grid"><label>Rhythmus<select id="income-schedule-frequency">${frequencyOptions}</select></label><label>Betrag<input id="income-schedule-amount" type="number" min="0" step="10" value="${firstAmount}"></label><label>Startmonat<select id="income-schedule-start">${monthOptions(schedule.startMonth)}</select></label><label>Endmonat<select id="income-schedule-end">${monthOptions(schedule.endMonth)}</select></label></div><div class="notice" id="income-schedule-modal-hint"></div><input id="income-schedule-line-id" type="hidden" value="${escapeHtml(line.id)}"><div class="modal-actions"><button class="secondary" data-action="income-schedule-cancel">Abbrechen</button><button data-action="income-schedule-save">Sofort übernehmen</button></div></section></div>`);
  updateIncomeScheduleModal();
}

function saveIncomeScheduleEditor() {
  const line = getLine(document.getElementById("income-schedule-line-id")?.value);
  if (!line) return;
  rememberHistory();
  const frequency = document.getElementById("income-schedule-frequency").value;
  if (frequency !== "custom") {
    const startMonth = Number(document.getElementById("income-schedule-start").value);
    const endMonth = Number(document.getElementById("income-schedule-end").value);
    setHouseholdSchedule(line, parseNumber(document.getElementById("income-schedule-amount").value), frequency, startMonth, endMonth);
  } else {
    line.frequency = "custom";
    syncLinkedHouseholdActual(line);
  }
  closeModal("income-schedule-modal");
  statusMessage = `Rhythmus für „${line.label}“ aktualisiert`;
  renderAll();
}

function openIncomeSectionManager() {
  closeModal("income-section-modal");
  const standardSections = [...Object.values(typeLabels).filter((label) => label !== "Sparen"), ...SAVINGS_HORIZONS.map((horizon) => horizon.section)];
  const sectionNames = [...new Set([...standardSections, ...currentPlan.incomeExpense.lines.map((line) => line.section || typeLabels[line.kind] || "Sonstiges")])];
  sectionNames.sort((first, second) => householdSectionSetting(first).order - householdSectionSetting(second).order || first.localeCompare(second));
  const rows = sectionNames.map((section, index) => {
    const setting = householdSectionSetting(section);
    const lineCount = currentPlan.incomeExpense.lines.filter((line) => (line.section || typeLabels[line.kind] || "Sonstiges") === section).length;
    const order = setting.order === 999 ? index + 1 : setting.order;
    return `<div class="income-section-manager-row" data-household-section-row data-section-key="${escapeHtml(section)}"><label class="checkbox-label"><input data-section-visible type="checkbox" ${setting.hidden ? "" : "checked"}> sichtbar</label><label>Anzeigename<input data-section-label value="${escapeHtml(setting.label)}"></label><label>Reihenfolge<input data-section-order type="number" min="1" step="1" value="${order}"></label><span>${lineCount} Position${lineCount === 1 ? "" : "en"}</span></div>`;
  }).join("");
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="income-section-modal"><section class="modal-card wide-modal" role="dialog" aria-modal="true" aria-labelledby="income-section-title"><div class="panel-heading"><div><p class="eyebrow">Tabellenstruktur</p><h2 id="income-section-title">Abschnitte verwalten</h2><p class="panel-lead">Abschnitte können für die Ansicht umbenannt, ausgeblendet und sortiert werden. Ausgeblendete Werte bleiben in allen Berechnungen enthalten.</p></div><button class="icon-button modal-close" data-action="income-section-cancel" aria-label="Schließen">×</button></div><div class="income-section-manager-list">${rows}</div><div class="modal-actions"><button class="secondary" data-action="income-section-reset">Standard wiederherstellen</button><span></span><button class="secondary" data-action="income-section-cancel">Abbrechen</button><button data-action="income-section-save">Sichern &amp; schließen</button></div></section></div>`);
}

function saveIncomeSectionManager() {
  rememberHistory();
  const settings = {};
  document.querySelectorAll("[data-household-section-row]").forEach((row) => {
    const section = row.dataset.sectionKey;
    settings[section] = {
      label: row.querySelector("[data-section-label]").value.trim() || section,
      hidden: !row.querySelector("[data-section-visible]").checked,
      order: Math.max(1, parseNumber(row.querySelector("[data-section-order]").value))
    };
  });
  currentPlan.incomeExpense.sectionSettings = settings;
  closeModal("income-section-modal");
  statusMessage = "Abschnittsansicht gespeichert";
  renderAll();
}

const withdrawalAssetTypes = ["liquidity", "security", "preciousMetal", "crypto", "pension"];

function withdrawalSelectionLabel() {
  const selected = currentPlan.forecastSettings.capitalSelection?.types || ["liquidity", "security", "preciousMetal"];
  if (withdrawalAssetTypes.every((type) => selected.includes(type))) return "Entnahme aus: Alle";
  const labels = selected.filter((type) => withdrawalAssetTypes.includes(type)).map((type) => assetLabels[type] || type);
  if (labels.length && labels.length <= 2) return `Entnahme aus: ${labels.join(" + ")}`;
  return `Entnahme aus: ${labels.length || 0} Klassen`;
}

function openWithdrawalSettings() {
  closeModal("withdrawal-settings-modal");
  const selected = currentPlan.forecastSettings.capitalSelection?.types || ["liquidity", "security", "preciousMetal"];
  const rows = withdrawalAssetTypes.map((type) => {
    const currentValue = Number(currentResult.forecast.categoriesAtFreedom?.[type] || currentResult.balance.byType?.[type] || 0);
    const detail = type === "pension" ? "Nur bei Behandlung des Vertrags als Entnahme" : `Prognosewert ${formatEuro(currentValue)}`;
    return `<label class="withdrawal-source-row"><input type="checkbox" data-withdrawal-source="${type}" ${selected.includes(type) ? "checked" : ""}><span><strong>${escapeHtml(assetLabels[type] || type)}</strong><small>${escapeHtml(detail)}</small></span><b>${formatEuro(currentValue)}</b></label>`;
  }).join("");
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="withdrawal-settings-modal"><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="withdrawal-settings-title"><div class="panel-heading"><div><p class="eyebrow">Entnahmephase</p><h2 id="withdrawal-settings-title">Entnahmequellen wählen</h2><p class="panel-lead">Nur die gewählten Anlageklassen finanzieren die automatische Entnahme. Alle übrigen Bestände bleiben erhalten und wachsen mit ihrer Rendite weiter.</p></div><button class="icon-button modal-close" data-action="withdrawal-settings-cancel" aria-label="Schließen">×</button></div><label class="modal-select-all"><input type="checkbox" id="withdrawal-source-all" ${withdrawalAssetTypes.every((type) => selected.includes(type)) ? "checked" : ""}> Alle Anlageklassen auswählen</label><div class="withdrawal-source-list">${rows}</div><div class="notice"><strong>Wunschentnahme:</strong> Den gewünschten Gesamtbetrag legst du oben als Wunschbudget fest. Der Planer zeigt anschließend Reichweite, Ziellücke und erforderliches Zusatzkapital.</div><div class="validation-message" id="withdrawal-settings-error" aria-live="polite"></div><div class="modal-actions"><button class="secondary" data-action="withdrawal-settings-cancel">Abbrechen</button><button data-action="withdrawal-settings-save">Sichern &amp; neu berechnen</button></div></section></div>`);
  document.getElementById("withdrawal-source-all").addEventListener("change", (event) => {
    document.querySelectorAll("[data-withdrawal-source]").forEach((input) => { input.checked = event.target.checked; });
  });
  document.querySelectorAll("[data-withdrawal-source]").forEach((input) => input.addEventListener("change", () => {
    document.getElementById("withdrawal-source-all").checked = withdrawalAssetTypes.every((type) => document.querySelector(`[data-withdrawal-source="${type}"]`)?.checked);
  }));
}

function saveWithdrawalSettings() {
  const selected = [...document.querySelectorAll("[data-withdrawal-source]:checked")].map((input) => input.dataset.withdrawalSource);
  if (!selected.length) {
    document.getElementById("withdrawal-settings-error").textContent = "Wähle mindestens eine Anlageklasse für die Entnahme aus.";
    return;
  }
  currentPlan.forecastSettings.capitalSelection = { types: selected };
  closeModal("withdrawal-settings-modal");
  statusMessage = "Entnahmequellen gespeichert und Prognose neu berechnet";
  renderAll();
}

function openFidEditor() {
  closeModal("fid-editor-modal");
  const saved = currentPlan.forecastSettings.fidComponents || [];
  const defaults = currentResult.forecast.fidComponents || [
    { id: "withdrawal", label: "Aus Vermögen", detail: "Liquidität", value: currentResult.forecast.monthlyWithdrawal },
    { id: "propertyCashflow", label: "CF. Immobilien", detail: "TEST Immobilie", value: currentResult.properties.propertyCashflow },
    { id: "expenses", label: "Ausgaben", detail: "Lebenshaltung", value: -Number(currentResult.cashflow.privateExpenses || 0) }
  ];
  const componentRows = defaults.map((component) => {
    const stored = saved.find((entry) => entry.id === component.id);
    const value = stored?.override == null ? "" : stored.override;
    return "<label class=\"fid-editor-row\"><span><input type=\"checkbox\" data-fid-enabled=\"" + component.id + "\" " + (stored?.enabled === false ? "" : "checked") + "> <strong>" + escapeHtml(component.label) + "</strong><small>" + escapeHtml(component.detail) + "</small></span><input type=\"number\" step=\"1\" data-fid-override=\"" + component.id + "\" value=\"" + value + "\" placeholder=\"" + roundMoney(component.value) + "\"></label>";
  }).join("");
  const capitalTypes = currentPlan.forecastSettings.capitalSelection?.types || ["liquidity", "security", "preciousMetal"];
  const capitalRows = assetTypes.map((type) => `<label><input type="checkbox" data-fid-capital-type="${type}" ${capitalTypes.includes(type) ? "checked" : ""}> ${escapeHtml(assetLabels[type])}</label>`).join("");
  document.body.insertAdjacentHTML("beforeend", "<div class=\"modal-backdrop\" id=\"fid-editor-modal\"><section class=\"modal-card\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"fid-editor-title\"><div class=\"panel-heading\"><div><p class=\"eyebrow\">Auswählen und bearbeiten</p><h2 id=\"fid-editor-title\">FID Score Kategorien bearbeiten</h2></div><button class=\"icon-button modal-close\" data-action=\"fid-cancel\" aria-label=\"Schließen\">×</button></div><label class=\"modal-select-all\"><input type=\"checkbox\" id=\"fid-select-all\" checked> Alle FID-Bausteine auswählen</label><div class=\"fid-editor-list\">" + componentRows + "</div><fieldset class=\"detail-fieldset\"><legend>Für Entnahme verfügbares Vermögen</legend><div class=\"option-strip\">" + capitalRows + "</div></fieldset><div class=\"fid-editor-total\"><span>Gesamt aktuell</span><strong>" + formatEuro(currentResult.forecast.fidRaw, true) + "</strong></div><div class=\"modal-actions\"><button class=\"secondary\" data-action=\"fid-cancel\">Abbrechen</button><button data-action=\"fid-save\">Sichern &amp; schließen</button></div></section></div>");
  document.getElementById("fid-select-all").addEventListener("change", (event) => document.querySelectorAll("[data-fid-enabled]").forEach((input) => { input.checked = event.target.checked; }));
}

function saveFidEditor() {
  currentPlan.forecastSettings.fidComponents = [...document.querySelectorAll("[data-fid-enabled]")].map((checkbox) => {
    const input = document.querySelector("[data-fid-override=\"" + checkbox.dataset.fidEnabled + "\"]");
    return { id: checkbox.dataset.fidEnabled, enabled: checkbox.checked, override: input?.value.trim() ? parseNumber(input.value) : null };
  });
  currentPlan.forecastSettings.capitalSelection = { types: [...document.querySelectorAll("[data-fid-capital-type]:checked")].map((checkbox) => checkbox.dataset.fidCapitalType) };
  closeModal("fid-editor-modal");
  statusMessage = "FID-Kategorien gespeichert";
  renderAll();
}

function openFreshMoneyEditor() {
  closeModal("fresh-money-modal");
  const oneTime = currentPlan.forecastSettings.freshMoney.byType.oneTime || {};
  const monthly = currentPlan.forecastSettings.freshMoney.byType.monthly || {};
  const rows = assetTypes.filter((type) => type !== "participation").map((type) => "<tr><td>" + assetLabels[type] + "</td><td><input type=\"number\" step=\"50\" data-fresh-money=\"oneTime\" data-fresh-type=\"" + type + "\" value=\"" + (oneTime[type] || "") + "\"></td><td><input type=\"number\" step=\"50\" data-fresh-money=\"monthly\" data-fresh-type=\"" + type + "\" value=\"" + (monthly[type] || "") + "\"></td></tr>").join("");
  document.body.insertAdjacentHTML("beforeend", "<div class=\"modal-backdrop\" id=\"fresh-money-modal\"><section class=\"modal-card\" role=\"dialog\" aria-modal=\"true\"><div class=\"panel-heading\"><div><p class=\"eyebrow\">Ansparphase</p><h2>Fresh Money</h2><p class=\"panel-lead\">Einmalige und monatliche Geldeinlagen je Anlageklasse.</p></div><button class=\"icon-button modal-close\" data-action=\"fresh-money-cancel\" aria-label=\"Schließen\">×</button></div><div class=\"table-scroll\"><table class=\"modal-table\"><thead><tr><th>Anlageklasse</th><th>Einmalig (€)</th><th>Monatlich (€)</th></tr></thead><tbody>" + rows + "</tbody><tfoot><tr><th>Gesamt</th><th id=\"fresh-money-one-time-total\">–</th><th id=\"fresh-money-monthly-total\">–</th></tr></tfoot></table></div><div class=\"modal-actions\"><button class=\"secondary\" data-action=\"fresh-money-reset\">Alle zurücksetzen</button><span></span><button class=\"secondary\" data-action=\"fresh-money-cancel\">Abbrechen</button><button data-action=\"fresh-money-save\">Sichern &amp; schließen</button></div></section></div>");
  updateFreshMoneyTotals();
}

function updateFreshMoneyTotals() {
  const sumFor = (kind) => [...document.querySelectorAll("[data-fresh-money=\"" + kind + "\"]")].reduce((total, input) => total + parseNumber(input.value), 0);
  const oneTime = sumFor("oneTime");
  const monthly = sumFor("monthly");
  if (document.getElementById("fresh-money-one-time-total")) document.getElementById("fresh-money-one-time-total").textContent = formatEuro(oneTime);
  if (document.getElementById("fresh-money-monthly-total")) document.getElementById("fresh-money-monthly-total").textContent = formatEuro(monthly);
}

function saveFreshMoneyEditor() {
  const byType = { oneTime: {}, monthly: {} };
  document.querySelectorAll("[data-fresh-money]").forEach((input) => { const value = parseNumber(input.value); if (value) byType[input.dataset.freshMoney][input.dataset.freshType] = value; });
  currentPlan.forecastSettings.freshMoney.byType = byType;
  currentPlan.forecastSettings.freshMoney.oneTime = Object.values(byType.oneTime).reduce((sum, value) => sum + value, 0);
  currentPlan.forecastSettings.freshMoney.monthly = Object.values(byType.monthly).reduce((sum, value) => sum + value, 0);
  currentPlan.forecastSettings.freshMoney.targetType = Object.keys(byType.oneTime)[0] || "liquidity";
  closeModal("fresh-money-modal");
  statusMessage = "Fresh Money gespeichert";
  renderAll();
}

function openRenteSettings() {
  closeModal("rente-settings-modal");
  const pension = currentPlan.forecastSettings.pensionSettings;
  const pensionAsset = currentPlan.assets.find((asset) => asset.type === "pension");
  /*
  document.body.insertAdjacentHTML("beforeend", "<div class=\"modal-backdrop\" id=\"rente-settings-modal\"><section class=\"modal-card\" role=\"dialog\" aria-modal=\"true\"><div class=\"panel-heading\"><div><p class=\"eyebrow\">Rentenverträge</p><h2>Rente Settings</h2><p class=\"panel-lead\">Konfiguriere, ob der Vertrag als Entnahme oder als monatliches Einkommen behandelt wird.</p></div><button class=\"icon-button modal-close\" data-action=\"rente-cancel\" aria-label=\"Schließen\">×</button></div><div class=\"rente-contract-card\"><strong>TEST Rente</strong><label>Yield %<input id=\"modal-pension-yield\" type=\"number\" step=\"0.1\" value=\"" + Number(pension.yieldRate || 0) * 100 + "\"></label><fieldset><legend>Behandlung bei Eintritt</legend><label><input type=\"radio\" name=\"modal-pension-mode\" value=\"entnahme\" " + (pension.mode === \"entnahme\" ? \"checked\" : \"\") + "> Entnahme</label><label><input type=\"radio\" name=\"modal-pension-mode\" value=\"rente\" " + (pension.mode !== \"entnahme\" ? \"checked\" : \"\") + "> Rente</label></fieldset></div><div class=\"form-grid\"><label>Rentenbeginn Alter<input id=\"modal-pension-entry-age\" type=\"number\" min=\"50\" max=\"90\" step=\"1\" value=\"" + pension.entryAge + "\"></label><label>Monatliche Rente<input id=\"modal-pension-income\" type=\"number\" min=\"0\" step=\"50\" value=\"" + pension.monthlyIncome + "\"></label><label>Fixe Rente monatlich<input id=\"modal-fixed-pension-income\" type=\"number\" min=\"0\" step=\"50\" value=\"" + pension.fixedIncome + "\"></label></div><div class=\"modal-actions\"><button class=\"secondary\" data-action=\"rente-cancel\">Abbrechen</button><button data-action=\"rente-save\">Speichern</button></div></section></div>");
}

  */
  const modal = document.createElement("div");
  modal.className = "modal-backdrop";
  modal.id = "rente-settings-modal";
  modal.innerHTML = "<section class='modal-card' role='dialog' aria-modal='true'><div class='panel-heading'><div><p class='eyebrow'>Rentenverträge</p><h2>Rente Settings</h2><p class='panel-lead'>Konfiguriere Ablauf, Beitrag und Behandlung des Vertrags im Zukunftsplaner.</p></div><button class='icon-button modal-close' data-action='rente-cancel' aria-label='Schließen'>×</button></div><div class='rente-contract-card'><strong>" + escapeHtml(pensionAsset?.label || "Rentenvertrag") + "</strong><label>Rendite %<input id='modal-pension-yield' type='number' step='0.1' value='" + (Number(pension.yieldRate || 0) * 100) + "'></label><fieldset><legend>Behandlung bei Eintritt</legend><label><input type='radio' name='modal-pension-mode' value='entnahme' " + (pension.mode === "entnahme" ? "checked" : "") + "> Entnahme</label><label><input type='radio' name='modal-pension-mode' value='rente' " + (pension.mode !== "entnahme" ? "checked" : "") + "> Rente</label></fieldset></div><div class='form-grid'><label>Rentenbeginn Alter<input id='modal-pension-entry-age' type='number' min='50' max='90' step='0.1' value='" + pension.entryAge + "'></label><label>Rentenbeginn Datum<input id='modal-pension-entry-date' type='month' value='" + escapeHtml(String(pension.entryDate || pensionAsset?.endDate || "").slice(0, 7)) + "'></label><label>Monatliche Rente<input id='modal-pension-income' type='number' min='0' step='1' value='" + pension.monthlyIncome + "'></label><label>Weitere fixe Rente monatlich<input id='modal-fixed-pension-income' type='number' min='0' step='1' value='" + pension.fixedIncome + "'></label><label>Zusätzlicher Rentenbeitrag<input id='modal-pension-contribution' type='number' min='0' step='10' value='" + pension.monthlyContribution + "'></label></div><div class='modal-actions'><button class='secondary' data-action='rente-cancel'>Abbrechen</button><button data-action='rente-save'>Speichern</button></div></section>";
  document.body.appendChild(modal);
}

function saveRenteSettings() {
  const pension = currentPlan.forecastSettings.pensionSettings;
  pension.entryAge = parseNumber(document.getElementById("modal-pension-entry-age").value);
  pension.entryDate = document.getElementById("modal-pension-entry-date").value ? `${document.getElementById("modal-pension-entry-date").value}-01` : "";
  pension.monthlyIncome = parseNumber(document.getElementById("modal-pension-income").value);
  pension.fixedIncome = parseNumber(document.getElementById("modal-fixed-pension-income").value);
  pension.monthlyContribution = parseNumber(document.getElementById("modal-pension-contribution").value);
  pension.yieldRate = parseNumber(document.getElementById("modal-pension-yield").value) / 100;
  pension.mode = document.querySelector("input[name=\"modal-pension-mode\"]:checked")?.value || "rente";
  closeModal("rente-settings-modal");
  statusMessage = "Rentenannahmen gespeichert";
  renderAll();
}

function openNetworthSettings() {
  closeModal("networth-settings-modal");
  /*
  document.body.insertAdjacentHTML("beforeend", "<div class=\"modal-backdrop\" id=\"networth-settings-modal\"><section class=\"modal-card\" role=\"dialog\" aria-modal=\"true\"><div class=\"panel-heading\"><div><p class=\"eyebrow\">Forecast-Ausgabe</p><h2>Nettovermögen Einstellungen</h2></div><button class=\"icon-button modal-close\" data-action=\"networth-cancel\" aria-label=\"Schließen\">×</button></div><label class=\"modal-option\"><input id=\"modal-networth-properties\" type=\"checkbox\" " + (currentPlan.forecastSettings.includeProperties !== false ? \"checked\" : \"\") + "> Immobilien &amp; Beteiligungen in die Projektion einbeziehen</label><p class=\"notice\">Die Einstellung wirkt auf die Vermögensverteilung und beide Phasendiagramme.</p><div class=\"modal-actions\"><button class=\"secondary\" data-action=\"networth-cancel\">Abbrechen</button><button data-action=\"networth-save\">Sichern &amp; schließen</button></div></section></div>");
}

  */
  const modal = document.createElement("div");
  modal.className = "modal-backdrop";
  modal.id = "networth-settings-modal";
  modal.innerHTML = "<section class='modal-card' role='dialog' aria-modal='true'><div class='panel-heading'><div><p class='eyebrow'>Forecast-Ausgabe</p><h2>Nettovermögen Einstellungen</h2></div><button class='icon-button modal-close' data-action='networth-cancel' aria-label='Schließen'>×</button></div><label class='modal-option'><input id='modal-networth-properties' type='checkbox' " + (currentPlan.forecastSettings.includeProperties !== false ? "checked" : "") + "> Immobilien &amp; Beteiligungen in die Projektion einbeziehen</label><p class='notice'>Die Einstellung wirkt auf die Vermögensverteilung und beide Phasendiagramme.</p><div class='modal-actions'><button class='secondary' data-action='networth-cancel'>Abbrechen</button><button data-action='networth-save'>Sichern &amp; schließen</button></div></section>";
  document.body.appendChild(modal);
}

function saveNetworthSettings() {
  const includeProperties = document.getElementById("modal-networth-properties").checked;
  currentPlan.forecastSettings.includeProperties = includeProperties;
  closeModal("networth-settings-modal");
  statusMessage = "Vermögensverteilung aktualisiert";
  renderAll();
}

function renderNotes() {
  document.getElementById("notes-list").innerHTML = currentPlan.notes.map((note) => `<article class="note-item ${note.priority || "normal"}"><div><input data-note-id="${note.id}" data-note-field="date" type="date" value="${escapeHtml(note.createdAt || "")}"><select data-note-id="${note.id}" data-note-field="priority"><option value="normal" ${note.priority === "normal" ? "selected" : ""}>Normal</option><option value="important" ${note.priority === "important" ? "selected" : ""}>Wichtig</option><option value="alarm" ${note.priority === "alarm" ? "selected" : ""}>Alarm</option></select></div><textarea data-note-id="${note.id}" data-note-field="text">${escapeHtml(note.text)}</textarea><button class="icon-button" data-remove-note="${note.id}" title="Notiz löschen">×</button></article>`).join("") || "<p>Keine Notizen erfasst</p>";
}

function renderVersioning() {
  const versionBody = document.getElementById("version-history-body");
  if (versionBody) {
    versionBody.innerHTML = versionRecords.slice(0, 30).map((version) => `<tr><td><strong>v${version.versionNumber}</strong></td><td>${escapeHtml(formatDateTime(version.createdAt))}</td><td>${escapeHtml(version.summary || "Gespeicherter Planstand")}</td><td><code>${escapeHtml(String(version.contentHash || "").slice(0, 12))}</code></td><td><div class="row-actions"><button class="secondary" data-compare-version="${escapeHtml(version.id)}">Vergleichen</button><button ${version.versionNumber === currentPlan.versionNumber ? "disabled" : ""} data-restore-version="${escapeHtml(version.id)}">Wiederherstellen</button></div></td></tr>`).join("") || "<tr><td colspan=\"5\">Noch keine Versionen vorhanden.</td></tr>";
  }
  const auditList = document.getElementById("audit-history-list");
  if (auditList) {
    auditList.innerHTML = auditRecords.slice(0, 40).map((event) => `<article class="audit-item"><span class="audit-dot"></span><div><strong>${escapeHtml(event.summary || event.action)}</strong><small>${escapeHtml(formatDateTime(event.createdAt))} · ${escapeHtml(event.action || "Ereignis")}</small></div></article>`).join("") || "<p>Noch keine Protokolleinträge.</p>";
  }
  const activeRecord = caseRecords.find((record) => record.id === currentPlan.caseVersionId);
  const archiveButton = document.querySelector('[data-action="archive-current-case"]');
  if (archiveButton) archiveButton.textContent = activeRecord?.archived ? "Akte reaktivieren" : "Akte archivieren";
  setText("current-content-hash", activeRecord?.contentHash ? activeRecord.contentHash.slice(0, 16) : "ungespeicherter Entwurf");
  setText("database-case-count", String(caseRecords.length));
  setText("database-version-count", String(versionRecords.length));
  setText("database-audit-count", String(auditRecords.length));
}

function scenarioResult(reference) {
  if (!reference || reference === "current") return { name: "Aktuelle Planung", plan: currentPlan, result: currentResult };
  const scenario = scenarioRecords.find((entry) => entry.id === reference);
  if (!scenario) return { name: "Aktuelle Planung", plan: currentPlan, result: currentResult };
  const plan = planWithScenario(currentPlan, scenario);
  return { name: scenario.name, plan, result: calculatePlan(plan), scenario };
}

function renderScenarioComparison() {
  const container = document.getElementById("scenario-comparison");
  if (!container) return;
  const first = scenarioResult(document.getElementById("scenario-compare-a")?.value || "current");
  const second = scenarioResult(document.getElementById("scenario-compare-b")?.value || scenarioRecords[0]?.id || "current");
  const finalRow = (entry) => entry.result.forecast.phaseMonthly?.at(-1) || entry.result.forecast.monthly?.at(-1) || {};
  const metrics = [
    ["Nettovermögen aktuell", first.result.balance.netWorth, second.result.balance.netWorth, "money"],
    ["Nettovermögen mit 90", finalRow(first).netWorth, finalRow(second).netWorth, "money"],
    ["Wunschbudget", first.result.forecast.desiredMonthlyBudget, second.result.forecast.desiredMonthlyBudget, "money"],
    ["Nachhaltig finanzierbar", first.result.forecast.sustainableMonthlyBudget, second.result.forecast.sustainableMonthlyBudget, "money"],
    ["Monatliche Ziellücke", first.result.forecast.incomeGapAtFreedom, second.result.forecast.incomeGapAtFreedom, "money"],
    ["Zusätzliches Zielkapital", first.result.forecast.capitalGapForGoal, second.result.forecast.capitalGapForGoal, "money"],
    ["Ø Monats-Cashflow", first.result.cashflow.averageCashflow, second.result.cashflow.averageCashflow, "money"],
    ["FID-Rohwert", first.result.forecast.fidRaw, second.result.forecast.fidRaw, "money"],
    ["Finanzielle Freiheit", Number(first.plan.forecastSettings.financialFreedomAge || first.result.forecast.pension.currentAge), Number(second.plan.forecastSettings.financialFreedomAge || second.result.forecast.pension.currentAge), "age"]
  ];
  const formatMetric = (value, type) => type === "age" ? `${Math.round(Number(value || 0))} Jahre` : formatEuro(value);
  container.innerHTML = `<div class="comparison-heading"><strong>${escapeHtml(first.name)}</strong><span>gegen</span><strong>${escapeHtml(second.name)}</strong></div><div class="comparison-table">${metrics.map(([label, firstValue, secondValue, type]) => { const difference = Number(secondValue || 0) - Number(firstValue || 0); return `<div><span>${escapeHtml(label)}</span><strong>${formatMetric(firstValue, type)}</strong><strong>${formatMetric(secondValue, type)}</strong><em class="${difference >= 0 ? "positive" : "negative"}">${difference >= 0 ? "+" : ""}${type === "age" ? `${Math.round(difference)} J.` : formatEuro(difference)}</em></div>`; }).join("")}</div>`;
}

function renderScenarios() {
  const list = document.getElementById("scenario-list");
  if (!list) return;
  list.innerHTML = scenarioRecords.map((scenario) => {
    const result = calculatePlan(planWithScenario(currentPlan, scenario));
    const finalNetWorth = (result.forecast.phaseMonthly?.at(-1) || result.forecast.monthly?.at(-1) || {}).netWorth || 0;
    return `<article class="scenario-card ${escapeHtml(scenario.color || "blue")}"><div><span class="scenario-color"></span><strong>${escapeHtml(scenario.name)}</strong><small>${escapeHtml(scenario.description || "Keine Beschreibung")}</small></div><dl><div><dt>Endvermögen</dt><dd>${formatEuro(finalNetWorth)}</dd></div><div><dt>Wunschbudget</dt><dd>${formatEuro(result.forecast.desiredMonthlyBudget, true)}</dd></div><div><dt>Zielstatus</dt><dd>${result.forecast.goalStatus === "achieved" ? "Gedeckt" : "Lücke"}</dd></div><div><dt>Stand</dt><dd>v${scenario.baseVersionNumber || "–"}</dd></div></dl><div class="row-actions"><button data-apply-scenario="${escapeHtml(scenario.id)}">Anwenden</button><button class="secondary" data-update-scenario="${escapeHtml(scenario.id)}">Aktualisieren</button><button class="secondary" data-duplicate-scenario="${escapeHtml(scenario.id)}">Kopieren</button><button class="danger-quiet" data-delete-scenario="${escapeHtml(scenario.id)}">Löschen</button></div></article>`;
  }).join("") || "<div class=\"empty-state\"><strong>Noch keine Szenarien</strong><p>Speichere die aktuellen Forecast-Annahmen als erste Vergleichsvariante.</p></div>";

  const options = `<option value="current">Aktuelle Planung</option>${scenarioRecords.map((scenario) => `<option value="${escapeHtml(scenario.id)}">${escapeHtml(scenario.name)}</option>`).join("")}`;
  ["scenario-compare-a", "scenario-compare-b"].forEach((id, index) => {
    const select = document.getElementById(id);
    if (!select) return;
    const previous = select.value;
    select.innerHTML = options;
    select.value = [...select.options].some((option) => option.value === previous) ? previous : index === 0 ? "current" : scenarioRecords[0]?.id || "current";
  });
  renderScenarioComparison();
  setText("scenario-count", String(scenarioRecords.length));
}

function renderExportHistory() {
  const body = document.getElementById("export-history-body");
  if (!body) return;
  body.innerHTML = exportRecords.map((record) => `<tr><td>${escapeHtml(formatDateTime(record.createdAt))}</td><td><strong>${escapeHtml(record.filename)}</strong><small>${escapeHtml(record.type.toUpperCase())}</small></td><td>v${record.versionNumber || "–"}</td><td>${numberFormat.format(Number(record.size || 0) / 1024)} KB</td><td><div class="row-actions"><button class="secondary" data-download-export="${escapeHtml(record.id)}" ${record.content ? "" : "disabled"}>Erneut laden</button><button class="danger-quiet" data-delete-export="${escapeHtml(record.id)}">Löschen</button></div></td></tr>`).join("") || "<tr><td colspan=\"5\">Noch keine Exporte für diese fiktive Akte.</td></tr>";
  setText("export-history-count", String(exportRecords.length));
}

function openNewCustomerDialog(sourceRecord = null) {
  closeModal("customer-editor-modal");
  const suggestedName = sourceRecord ? `${sourceRecord.displayName} – Kopie` : `Neue Kundenakte ${caseRecords.length + 1}`;
  const suggestedLabel = sourceRecord ? `${sourceRecord.caseLabel} – Kopie` : "Neue Finanzplanung";
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="customer-editor-modal"><section class="modal-card" role="dialog" aria-modal="true"><div class="panel-heading"><div><p class="eyebrow">Lokale Kundenakte</p><h2>${sourceRecord ? "Fall kopieren" : "Leere Akte anlegen"}</h2><p class="panel-lead">Diese interne Testversion darf ausschließlich erfundene Personen und Werte enthalten.</p></div><button class="icon-button modal-close" data-action="customer-editor-cancel" aria-label="Schließen">×</button></div><div class="form-grid"><label>Fiktiver Name<input id="new-customer-name" value="${escapeHtml(suggestedName)}"></label><label>Geburtsdatum<input id="new-customer-birth-date" type="date" value="${escapeHtml(sourceRecord?.plan?.customer?.birthDate || "")}"></label><label>Fallbezeichnung<input id="new-customer-label" value="${escapeHtml(suggestedLabel)}"></label></div><label class="modal-option"><input id="new-customer-fictional" type="checkbox"> Ich bestätige, dass Name und Daten vollständig fiktiv sind.</label><input id="new-customer-source" type="hidden" value="${escapeHtml(sourceRecord?.id || "")}"><div class="modal-actions"><button class="secondary" data-action="customer-editor-cancel">Abbrechen</button><button data-action="customer-editor-save">Akte anlegen</button></div></section></div>`);
}

async function saveCustomerDialog() {
  if (!document.getElementById("new-customer-fictional")?.checked) {
    statusMessage = "Bitte bestätige zuerst die ausschließliche Verwendung fiktiver Daten";
    setText("status", statusMessage);
    return;
  }
  const customer = {
    displayName: document.getElementById("new-customer-name").value.trim() || "Neue Kundenakte",
    birthDate: document.getElementById("new-customer-birth-date").value,
    caseLabel: document.getElementById("new-customer-label").value.trim() || "Neue Finanzplanung"
  };
  const sourceId = document.getElementById("new-customer-source").value;
  let saved;
  if (sourceId) saved = await dataStore.duplicateCase(sourceId, customer);
  else {
    const template = makeBlankPlan();
    template.advisorId = advisorProfile?.installationId || null;
    saved = await dataStore.createCase(template, customer);
  }
  closeModal("customer-editor-modal");
  await refreshRepositoryState();
  await openCase(saved.plan.caseVersionId, "customer");
  scheduleOneDriveSync();
}

function openVersionCompare(versionId) {
  const version = versionRecords.find((entry) => entry.id === versionId);
  if (!version) return;
  closeModal("version-compare-modal");
  const historical = calculatePlan(normalizePlan(version.plan));
  const metrics = [
    ["Nettovermögen", historical.balance.netWorth, currentResult.balance.netWorth],
    ["Bruttovermögen", historical.balance.grossAssets, currentResult.balance.grossAssets],
    ["Ø Monats-Cashflow", historical.cashflow.averageCashflow, currentResult.cashflow.averageCashflow],
    ["FID-Rohwert", historical.forecast.fidRaw, currentResult.forecast.fidRaw],
    ["Verbindlichkeiten", historical.balance.liabilities, currentResult.balance.liabilities]
  ];
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="version-compare-modal"><section class="modal-card wide-modal" role="dialog" aria-modal="true"><div class="panel-heading"><div><p class="eyebrow">Versionsvergleich</p><h2>Version ${version.versionNumber} gegen aktuellen Entwurf</h2><p class="panel-lead">Gespeichert am ${escapeHtml(formatDateTime(version.createdAt))}</p></div><button class="icon-button modal-close" data-action="version-compare-close">×</button></div><div class="comparison-table version-comparison"><div class="comparison-header"><span>Kennzahl</span><strong>v${version.versionNumber}</strong><strong>Aktuell</strong><em>Differenz</em></div>${metrics.map(([label, oldValue, currentValue]) => { const difference = Number(currentValue || 0) - Number(oldValue || 0); return `<div><span>${escapeHtml(label)}</span><strong>${formatEuro(oldValue)}</strong><strong>${formatEuro(currentValue)}</strong><em class="${difference >= 0 ? "positive" : "negative"}">${difference >= 0 ? "+" : ""}${formatEuro(difference)}</em></div>`; }).join("")}</div><div class="modal-actions"><button class="secondary" data-action="version-compare-close">Schließen</button><button data-restore-version="${escapeHtml(version.id)}">Diese Version wiederherstellen</button></div></section></div>`);
}

function openRestoreVersionDialog(versionId) {
  const version = versionRecords.find((entry) => entry.id === versionId);
  if (!version) return;
  closeModal("version-restore-modal");
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="version-restore-modal"><section class="modal-card compact-modal" role="dialog" aria-modal="true"><p class="eyebrow">Sicherer Rücksprung</p><h2>Version ${version.versionNumber} wiederherstellen?</h2><p>Der aktuelle Stand wird nicht überschrieben, sondern bleibt als bisherige Version erhalten. Aus dem alten Stand entsteht eine neue Version.</p><div class="modal-actions"><button class="secondary" data-action="version-restore-cancel">Abbrechen</button><button data-confirm-restore="${escapeHtml(version.id)}">Als neue Version wiederherstellen</button></div></section></div>`);
}

function openResetDialog() {
  closeModal("reset-case-modal");
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="reset-case-modal"><section class="modal-card compact-modal" role="dialog" aria-modal="true"><p class="eyebrow">Fiktiver Teststand</p><h2>Arbeitskopie zurücksetzen?</h2><p>Die gespeicherten Versionen bleiben erhalten. Erst ein erneutes Speichern erzeugt einen neuen dauerhaften Planstand.</p><div class="modal-actions"><button class="secondary" data-action="reset-cancel">Abbrechen</button><button class="danger" data-action="reset-confirm">Arbeitskopie zurücksetzen</button></div></section></div>`);
}

function openAssetDetails(assetId) {
  const asset = getAsset(assetId);
  if (!asset) return;
  closeModal("asset-detail-modal");
  const typeOptions = assetTypes.map((type) => `<option value="${type}" ${asset.type === type ? "selected" : ""}>${assetLabels[type]}</option>`).join("");
  const propertySection = asset.type === "property" ? `<fieldset class="detail-fieldset"><legend>Immobilien-Cashflow</legend><div class="form-grid"><label>Nutzung<select id="asset-detail-property-use"><option value="investment" ${asset.propertyUse !== "home" ? "selected" : ""}>Kapitalanlage</option><option value="home" ${asset.propertyUse === "home" ? "selected" : ""}>Eigenheim / persönliche Residenz</option></select></label><label>Cashflow-Modus<select id="asset-detail-cashflow-mode"><option value="manual" ${asset.cashflowMode !== "calculated" ? "selected" : ""}>Manueller Monatswert</option><option value="calculated" ${asset.cashflowMode === "calculated" ? "selected" : ""}>Aus Miete und Kosten berechnen</option></select></label><label>Manueller Cashflow<input id="asset-detail-cashflow" type="number" step="10" value="${asset.monthlyCashflow || 0}"></label><label>Bruttomiete monatlich<input id="asset-detail-rent" type="number" step="10" value="${asset.monthlyGrossRent || asset.rent || 0}"></label><label>Betriebskosten<input id="asset-detail-operating" type="number" step="10" value="${asset.operatingCosts || 0}"></label><label>Hausgeld<input id="asset-detail-house-money" type="number" step="10" value="${asset.houseMoney || 0}"></label><label>Verwaltung<input id="asset-detail-management" type="number" step="10" value="${asset.managementCosts || 0}"></label><label>Instandhaltungsrücklage<input id="asset-detail-maintenance" type="number" step="10" value="${asset.maintenanceReserve || 0}"></label><label>Leerstandsreserve<input id="asset-detail-vacancy" type="number" step="10" value="${asset.vacancyReserve || 0}"></label><label>Grundsteuer monatlich<input id="asset-detail-property-tax" type="number" step="10" value="${asset.propertyTaxMonthly || 0}"></label><label>Sonstige Objektkosten<input id="asset-detail-other-costs" type="number" step="10" value="${asset.otherPropertyCosts || 0}"></label></div><p class="notice">Darlehensstand, Kapitaldienst und Nettovermögen werden aus den im Kreditdialog zugeordneten Finanzierungen abgeleitet.</p></fieldset><fieldset class="detail-fieldset"><legend>Verkaufsszenario</legend><div class="form-grid"><label>Geplanter Verkaufserlös<input id="asset-detail-sale-value" type="number" step="1000" value="${asset.saleValue || asset.currentValue || 0}"></label><label>Feste Verkaufskosten<input id="asset-detail-sale-costs" type="number" step="100" value="${asset.saleCosts || 0}"></label><label>Verkaufskostenquote %<input id="asset-detail-sale-rate" type="number" step="0.1" value="${Number(asset.saleCostsRate || 0) * 100}"></label><label>Letzte Mieterhöhung<input id="asset-detail-rent-increase" type="date" value="${escapeHtml(asset.lastRentIncrease || "")}"></label></div></fieldset>` : `<fieldset class="detail-fieldset"><legend>Erträge und Laufzeit</legend><div class="form-grid"><label>Monatlicher Cashflow<input id="asset-detail-cashflow" type="number" step="10" value="${asset.monthlyCashflow || 0}"></label></div></fieldset>`;
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="asset-detail-modal"><section class="modal-card wide-modal" role="dialog" aria-modal="true"><div class="panel-heading"><div><p class="eyebrow">Vermögenswert</p><h2>${escapeHtml(asset.label)}</h2><p class="panel-lead">Bestand, Erträge, Sparrate, Kosten und Laufzeit werden in einem fachlichen Datensatz geführt.</p></div><button class="icon-button modal-close" data-action="asset-detail-cancel">×</button></div><div class="form-grid"><label>Bezeichnung<input id="asset-detail-label" value="${escapeHtml(asset.label)}"></label><label>Anlageklasse<select id="asset-detail-type">${typeOptions}</select></label><label>Aktueller Wert<input id="asset-detail-value" type="number" step="100" value="${asset.currentValue || 0}"></label><label>Kaufpreis<input id="asset-detail-purchase" type="number" step="100" value="${asset.purchasePrice || 0}"></label><label>Reguläre Sparrate monatlich<input id="asset-detail-contribution" type="number" min="0" step="10" value="${asset.monthlyContribution ?? ""}" placeholder="Automatisch aus Haushaltsposition"></label><label>Individuelle Rendite p. a. %<input id="asset-detail-yield" type="number" step="0.1" value="${Number(asset.annualYield || 0) * 100}"></label><label class="checkbox-label"><input id="asset-detail-individual-yield" type="checkbox" ${asset.useIndividualYield === true ? "checked" : ""}> Individuelle statt Klassenrendite verwenden</label><label>Beginn<input id="asset-detail-start" type="date" value="${escapeHtml(asset.startDate || "")}"></label><label>Ablauf<input id="asset-detail-end" type="date" value="${escapeHtml(asset.endDate || "")}"></label><label class="checkbox-label"><input id="asset-detail-forecast" type="checkbox" ${asset.isForecastRelevant !== false ? "checked" : ""}> Im Forecast berücksichtigen</label></div>${propertySection}<input id="asset-detail-id" type="hidden" value="${escapeHtml(asset.id)}"><div class="modal-actions"><button class="secondary" data-action="asset-detail-cancel">Abbrechen</button><button data-action="asset-detail-save">Details speichern</button></div></section></div>`);
}

function saveAssetDetails() {
  const asset = getAsset(document.getElementById("asset-detail-id").value);
  if (!asset) return;
  rememberHistory();
  asset.label = document.getElementById("asset-detail-label").value.trim() || asset.label;
  asset.type = document.getElementById("asset-detail-type").value;
  asset.currentValue = parseNumber(document.getElementById("asset-detail-value").value);
  asset.purchasePrice = parseNumber(document.getElementById("asset-detail-purchase").value);
  asset.monthlyContribution = document.getElementById("asset-detail-contribution").value === "" ? null : parseNumber(document.getElementById("asset-detail-contribution").value);
  asset.annualYield = parseNumber(document.getElementById("asset-detail-yield").value) / 100;
  asset.useIndividualYield = document.getElementById("asset-detail-individual-yield").checked;
  asset.startDate = document.getElementById("asset-detail-start").value;
  asset.endDate = document.getElementById("asset-detail-end").value;
  asset.isForecastRelevant = document.getElementById("asset-detail-forecast").checked;
  asset.monthlyCashflow = parseNumber(document.getElementById("asset-detail-cashflow").value);
  if (asset.type === "property" && document.getElementById("asset-detail-cashflow-mode")) {
    asset.propertyUse = document.getElementById("asset-detail-property-use").value === "home" ? "home" : "investment";
    asset.cashflowMode = document.getElementById("asset-detail-cashflow-mode").value;
    asset.monthlyGrossRent = parseNumber(document.getElementById("asset-detail-rent").value);
    asset.rent = asset.monthlyGrossRent;
    asset.operatingCosts = parseNumber(document.getElementById("asset-detail-operating").value);
    asset.houseMoney = parseNumber(document.getElementById("asset-detail-house-money").value);
    asset.managementCosts = parseNumber(document.getElementById("asset-detail-management").value);
    asset.maintenanceReserve = parseNumber(document.getElementById("asset-detail-maintenance").value);
    asset.vacancyReserve = parseNumber(document.getElementById("asset-detail-vacancy").value);
    asset.propertyTaxMonthly = parseNumber(document.getElementById("asset-detail-property-tax").value);
    asset.otherPropertyCosts = parseNumber(document.getElementById("asset-detail-other-costs").value);
    asset.saleValue = parseNumber(document.getElementById("asset-detail-sale-value").value);
    asset.saleCosts = parseNumber(document.getElementById("asset-detail-sale-costs").value);
    asset.saleCostsRate = parseNumber(document.getElementById("asset-detail-sale-rate").value) / 100;
    asset.lastRentIncrease = document.getElementById("asset-detail-rent-increase").value;
  }
  closeModal("asset-detail-modal");
  statusMessage = "Vermögensdetails übernommen";
  renderAll();
}

function openLoanDetails(loanId) {
  const loan = getLoan(loanId);
  if (!loan) return;
  closeModal("loan-detail-modal");
  const propertyOptions = `<option value="">Keine Zuordnung</option>${currentPlan.assets.filter((asset) => asset.type === "property").map((asset) => `<option value="${escapeHtml(asset.id)}" ${loan.propertyId === asset.id ? "selected" : ""}>${escapeHtml(asset.label)}</option>`).join("")}`;
  const extraRepayments = (loan.extraRepayments || []).map((entry) => `${entry.monthIndex}:${entry.amount}`).join("\n");
  const schedule = currentResult.loanSchedules.find((entry) => entry.loanId === loan.id)?.schedule.slice(0, 24) || [];
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="loan-detail-modal"><section class="modal-card wide-modal" role="dialog" aria-modal="true"><div class="panel-heading"><div><p class="eyebrow">Kreditvertrag</p><h2>${escapeHtml(loan.label)}</h2><p class="panel-lead">Das Tilgungsmodell steuert Rate, Zinsanteil, Sondertilgung und Restschuld im Forecast.</p></div><button class="icon-button modal-close" data-action="loan-detail-cancel">×</button></div><div class="form-grid"><label>Bezeichnung<input id="loan-detail-label" value="${escapeHtml(loan.label)}"></label><label>Bank<input id="loan-detail-bank" value="${escapeHtml(loan.bank || "")}"></label><label>Darlehensnummer<input id="loan-detail-number" value="${escapeHtml(loan.loanNumber || "")}"></label><label>Ursprünglicher Betrag<input id="loan-detail-original" type="number" step="100" value="${loan.originalAmount || loan.remainingBalance || 0}"></label><label>Restschuld<input id="loan-detail-balance" type="number" step="100" value="${loan.remainingBalance || 0}"></label><label>Tilgungsmodell<select id="loan-detail-mode"><option value="declining-rate" ${loan.repaymentMode === "declining-rate" ? "selected" : ""}>Fallende Rate</option><option value="annuity" ${loan.repaymentMode === "annuity" ? "selected" : ""}>Feste Annuität</option><option value="fixed-principal" ${loan.repaymentMode === "fixed-principal" ? "selected" : ""}>Feste Tilgung</option><option value="interest-only" ${loan.repaymentMode === "interest-only" ? "selected" : ""}>Endfällig</option></select></label><label>Zins p. a. %<input id="loan-detail-interest" type="number" step="0.1" value="${Number(loan.interestRate || 0) * 100}"></label><label>Tilgung p. a. %<input id="loan-detail-repayment" type="number" step="0.1" value="${Number(loan.repaymentRate || 0) * 100}"></label><label>Vertragliche Monatsrate<input id="loan-detail-payment" type="number" step="10" value="${loan.monthlyPayment || 0}"></label><label>Tilgungsfreie Monate<input id="loan-detail-free-months" type="number" min="0" step="1" value="${loan.repaymentFreeMonths || 0}"></label><label>Laufzeit in Monaten<input id="loan-detail-term" type="number" min="0" step="1" value="${loan.termMonths || 0}"></label><label>Immobilie<select id="loan-detail-property">${propertyOptions}</select></label><label>Beginn<input id="loan-detail-start" type="date" value="${escapeHtml(loan.startDate || "")}"></label><label>Ende<input id="loan-detail-end" type="date" value="${escapeHtml(loan.endDate || "")}"></label></div><label>Sondertilgungen – je Zeile Monat:Betrag<textarea id="loan-detail-extra" placeholder="12:5000\n24:5000">${escapeHtml(extraRepayments)}</textarea></label><div class="table-scroll mini-schedule"><table><thead><tr><th>Monat</th><th>Anfang</th><th>Zins</th><th>Regulär</th><th>Sondertilgung</th><th>Rate</th><th>Restschuld</th></tr></thead><tbody>${schedule.map((row) => `<tr><td>${row.monthIndex}</td><td>${formatEuro(row.openingBalance)}</td><td>${formatEuro(row.interest)}</td><td>${formatEuro(row.regularRepayment)}</td><td>${formatEuro(row.extraRepayment)}</td><td>${formatEuro(row.payment)}</td><td>${formatEuro(row.closingBalance)}</td></tr>`).join("")}</tbody></table></div><input id="loan-detail-id" type="hidden" value="${escapeHtml(loan.id)}"><div class="modal-actions"><button class="secondary" data-action="loan-detail-cancel">Abbrechen</button><button data-action="loan-detail-save">Vertrag speichern</button></div></section></div>`);
}

function saveLoanDetails() {
  const loan = getLoan(document.getElementById("loan-detail-id").value);
  if (!loan) return;
  rememberHistory();
  loan.label = document.getElementById("loan-detail-label").value.trim() || loan.label;
  loan.bank = document.getElementById("loan-detail-bank").value.trim();
  loan.loanNumber = document.getElementById("loan-detail-number").value.trim();
  loan.originalAmount = parseNumber(document.getElementById("loan-detail-original").value);
  loan.remainingBalance = parseNumber(document.getElementById("loan-detail-balance").value);
  loan.repaymentMode = document.getElementById("loan-detail-mode").value;
  loan.interestRate = parseNumber(document.getElementById("loan-detail-interest").value) / 100;
  loan.repaymentRate = parseNumber(document.getElementById("loan-detail-repayment").value) / 100;
  loan.monthlyPayment = parseNumber(document.getElementById("loan-detail-payment").value);
  loan.repaymentFreeMonths = parseNumber(document.getElementById("loan-detail-free-months").value);
  loan.termMonths = parseNumber(document.getElementById("loan-detail-term").value);
  loan.propertyId = document.getElementById("loan-detail-property").value;
  loan.assetType = loan.propertyId ? "property" : "";
  loan.startDate = document.getElementById("loan-detail-start").value;
  loan.endDate = document.getElementById("loan-detail-end").value;
  loan.extraRepayments = document.getElementById("loan-detail-extra").value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => { const [monthIndex, amount] = line.split(":"); return { monthIndex: Math.max(1, parseNumber(monthIndex)), amount: Math.max(0, parseNumber(amount)) }; }).filter((entry) => entry.amount > 0);
  closeModal("loan-detail-modal");
  statusMessage = "Kreditvertrag und Tilgungsmodell gespeichert";
  renderAll();
}

function openRiskDetails(riskId) {
  const contract = getRisk(riskId);
  if (!contract) return;
  closeModal("risk-detail-modal");
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="risk-detail-modal"><section class="modal-card" role="dialog" aria-modal="true"><div class="panel-heading"><div><p class="eyebrow">Versicherungsvertrag</p><h2>${escapeHtml(contract.label)}</h2></div><button class="icon-button modal-close" data-action="risk-detail-cancel">×</button></div><div class="form-grid"><label>Bezeichnung<input id="risk-detail-label" value="${escapeHtml(contract.label)}"></label><label>Art<select id="risk-detail-type"><option value="death" ${contract.type === "death" ? "selected" : ""}>Todesfall</option><option value="disability" ${contract.type === "disability" ? "selected" : ""}>Berufsunfähigkeit</option></select></label><label>Gesellschaft<input id="risk-detail-provider" value="${escapeHtml(contract.provider || "")}"></label><label>Vertragsnummer<input id="risk-detail-number" value="${escapeHtml(contract.policyNumber || "")}"></label><label>Versicherungssumme<input id="risk-detail-sum" type="number" step="100" value="${contract.insuredSum || 0}"></label><label>Monatliche Leistung<input id="risk-detail-benefit" type="number" step="50" value="${contract.monthlyBenefit || 0}"></label><label>Monatlicher Beitrag<input id="risk-detail-premium" type="number" step="1" value="${contract.monthlyPremium || 0}"></label><label>Dynamik p. a. %<input id="risk-detail-increase" type="number" step="0.1" value="${Number(contract.annualIncrease || 0) * 100}"></label><label>Beginn<input id="risk-detail-start" type="date" value="${escapeHtml(contract.startDate || "")}"></label><label>Ablauf<input id="risk-detail-end" type="date" value="${escapeHtml(contract.endDate || "")}"></label></div><label>Notizen<textarea id="risk-detail-notes">${escapeHtml(contract.notes || "")}</textarea></label><input id="risk-detail-id" type="hidden" value="${escapeHtml(contract.id)}"><div class="modal-actions"><button class="secondary" data-action="risk-detail-cancel">Abbrechen</button><button data-action="risk-detail-save">Vertrag speichern</button></div></section></div>`);
}

function saveRiskDetails() {
  const contract = getRisk(document.getElementById("risk-detail-id").value);
  if (!contract) return;
  rememberHistory();
  contract.label = document.getElementById("risk-detail-label").value.trim() || contract.label;
  contract.type = document.getElementById("risk-detail-type").value;
  contract.provider = document.getElementById("risk-detail-provider").value.trim();
  contract.policyNumber = document.getElementById("risk-detail-number").value.trim();
  contract.insuredSum = parseNumber(document.getElementById("risk-detail-sum").value);
  contract.monthlyBenefit = parseNumber(document.getElementById("risk-detail-benefit").value);
  contract.monthlyPremium = parseNumber(document.getElementById("risk-detail-premium").value);
  contract.annualIncrease = parseNumber(document.getElementById("risk-detail-increase").value) / 100;
  contract.startDate = document.getElementById("risk-detail-start").value;
  contract.endDate = document.getElementById("risk-detail-end").value;
  contract.notes = document.getElementById("risk-detail-notes").value.trim();
  closeModal("risk-detail-modal");
  statusMessage = "Versicherungsvertrag gespeichert";
  renderAll();
}

function openDeleteEntryDialog(kind, id) {
  const records = { asset: getAsset(id), loan: getLoan(id), risk: getRisk(id), tracking: getSnapshot(id), note: getNote(id), income: getLine(id) };
  const record = records[kind];
  if (!record) return;
  const labels = { asset: "Vermögenswert", loan: "Kredit", risk: "Versicherungsvertrag", tracking: "Tracking-Snapshot", note: "Notiz", income: "Einnahmen-/Ausgabenposition" };
  closeModal("entry-delete-modal");
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="entry-delete-modal"><section class="modal-card compact-modal" role="dialog" aria-modal="true"><p class="eyebrow">Löschbestätigung</p><h2>${labels[kind]} löschen?</h2><p><strong>${escapeHtml(record.label || record.text || record.date || "Ausgewählter Eintrag")}</strong> wird nur aus dem aktuellen Entwurf entfernt. Gespeicherte Versionen bleiben unverändert.</p><div class="modal-actions"><button class="secondary" data-action="entry-delete-cancel">Abbrechen</button><button class="danger" data-confirm-delete-entry="${escapeHtml(id)}" data-entry-kind="${escapeHtml(kind)}">Eintrag löschen</button></div></section></div>`);
}

function confirmDeleteEntry(kind, id) {
  rememberHistory();
  if (kind === "asset") currentPlan.assets = currentPlan.assets.filter((entry) => entry.id !== id);
  if (kind === "loan") currentPlan.liabilities = currentPlan.liabilities.filter((entry) => entry.id !== id);
  if (kind === "risk") currentPlan.riskContracts = currentPlan.riskContracts.filter((entry) => entry.id !== id);
  if (kind === "tracking") currentPlan.trackingSnapshots = currentPlan.trackingSnapshots.filter((entry) => (entry.id || entry.date) !== id);
  if (kind === "note") currentPlan.notes = currentPlan.notes.filter((entry) => entry.id !== id);
  if (kind === "income") currentPlan.incomeExpense.lines = currentPlan.incomeExpense.lines.filter((entry) => entry.id !== id);
  closeModal("entry-delete-modal");
  statusMessage = "Eintrag aus aktuellem Entwurf entfernt";
  renderAll();
}

function openDeleteCurrentCaseDialog() {
  closeModal("case-delete-modal");
  const name = currentPlan.customer.displayName || "Fiktiver Testfall";
  const isLastCase = caseRecords.length <= 1;
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="case-delete-modal"><section class="modal-card compact-modal" role="dialog" aria-modal="true"><p class="eyebrow">Endgültiges lokales Löschen</p><h2>${escapeHtml(name)} löschen?</h2><p>Diese Aktion entfernt die Akte einschließlich aller lokalen Versionen, Szenarien, Exporte und Protokolle. Externe OneDrive-/SharePoint-Pakete werden nicht verändert.</p>${isLastCase ? `<div class="notice"><strong>Nicht möglich:</strong> Die letzte lokale Testakte kann nicht gelöscht werden. Lege zuerst einen weiteren fiktiven Fall an.</div>` : `<label>Zur Bestätigung den Namen exakt eingeben<input id="case-delete-confirmation" autocomplete="off" placeholder="${escapeHtml(name)}"></label><div id="case-delete-error" class="validation-message"></div>`}<div class="modal-actions"><button class="secondary" data-action="case-delete-cancel">Abbrechen</button>${isLastCase ? "" : `<button class="danger" data-action="case-delete-confirm">Endgültig löschen</button>`}</div></section></div>`);
}

async function deleteCurrentCase() {
  const expectedName = currentPlan.customer.displayName || "Fiktiver Testfall";
  const confirmation = document.getElementById("case-delete-confirmation")?.value.trim();
  if (confirmation !== expectedName) {
    const error = document.getElementById("case-delete-error");
    if (error) error.textContent = "Der eingegebene Name stimmt nicht exakt überein.";
    return;
  }
  const deletedCaseId = currentPlan.caseVersionId;
  await dataStore.deleteCase(deletedCaseId);
  closeModal("case-delete-modal");
  caseRecords = await dataStore.listCases({ includeArchived: true });
  const nextCase = caseRecords.find((record) => !record.archived) || caseRecords[0];
  await openCase(nextCase.id, "customers");
  statusMessage = "Fiktive Kundenakte endgültig aus der lokalen Datenbank gelöscht";
  renderAll();
  scheduleOneDriveSync();
}

async function archiveCurrentCase() {
  const record = caseRecords.find((entry) => entry.id === currentPlan.caseVersionId);
  if (!record) return;
  await dataStore.archiveCase(record.id, !record.archived);
  await refreshRepositoryState();
  statusMessage = record.archived ? "Fiktive Kundenakte reaktiviert" : "Fiktive Kundenakte archiviert";
  renderAll();
  scheduleOneDriveSync();
}

function openRemovePartnerDialog() {
  closeModal("partner-delete-modal");
  const partner = currentPlan.customer.partner;
  if (!partner) return;
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="partner-delete-modal"><section class="modal-card compact-modal" role="dialog" aria-modal="true"><p class="eyebrow">Zweite Person</p><h2>Partnerdaten entfernen?</h2><p>${escapeHtml(`${partner.firstName || "Fiktive"} ${partner.lastName || "Partnerperson"}`.trim())} wird nur aus dem aktuellen Entwurf entfernt. Gespeicherte Versionen bleiben erhalten.</p><div class="modal-actions"><button class="secondary" data-action="partner-delete-cancel">Abbrechen</button><button class="danger" data-action="partner-delete-confirm">Partner entfernen</button></div></section></div>`);
}

function openScenarioDialog(scenario = null) {
  closeModal("scenario-editor-modal");
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="scenario-editor-modal"><section class="modal-card" role="dialog" aria-modal="true"><div class="panel-heading"><div><p class="eyebrow">Planungsvariante</p><h2>${scenario ? "Szenario aktualisieren" : "Szenario speichern"}</h2><p class="panel-lead">Gespeichert werden Forecast-, Spar- und Risikoannahmen. Stammdaten und Bestände bleiben unverändert.</p></div><button class="icon-button modal-close" data-action="scenario-cancel">×</button></div><div class="form-grid"><label>Name<input id="scenario-name" value="${escapeHtml(scenario?.name || `Szenario ${scenarioRecords.length + 1}`)}"></label><label>Farbe<select id="scenario-color"><option value="blue" ${scenario?.color === "blue" ? "selected" : ""}>Blau</option><option value="green" ${scenario?.color === "green" ? "selected" : ""}>Grün</option><option value="orange" ${scenario?.color === "orange" ? "selected" : ""}>Orange</option><option value="purple" ${scenario?.color === "purple" ? "selected" : ""}>Violett</option></select></label></div><label>Beschreibung<textarea id="scenario-description">${escapeHtml(scenario?.description || "")}</textarea></label><input id="scenario-id" type="hidden" value="${escapeHtml(scenario?.id || "")}"><div class="scenario-capture-summary"><span>Basisversion <strong>v${currentPlan.versionNumber}</strong></span><span>Wunschbudget <strong>${formatEuro(currentResult.forecast.desiredMonthlyBudget, true)}</strong></span><span>Ziellücke <strong>${formatEuro(currentResult.forecast.incomeGapAtFreedom, true)}</strong></span><span>FID <strong>${formatEuro(currentResult.forecast.fidRaw)}</strong></span></div><div class="modal-actions"><button class="secondary" data-action="scenario-cancel">Abbrechen</button><button data-action="scenario-save">${scenario ? "Mit aktuellen Annahmen aktualisieren" : "Szenario speichern"}</button></div></section></div>`);
}

async function saveScenarioDialog() {
  const scenarioId = document.getElementById("scenario-id").value || null;
  const existing = scenarioRecords.find((scenario) => scenario.id === scenarioId);
  await dataStore.saveScenario(currentPlan.caseVersionId, {
    ...existing,
    id: scenarioId,
    name: document.getElementById("scenario-name").value.trim() || "Unbenanntes Szenario",
    description: document.getElementById("scenario-description").value.trim(),
    color: document.getElementById("scenario-color").value,
    baseVersionNumber: currentPlan.versionNumber,
    assumptions: scenarioAssumptions(currentPlan)
  });
  scenarioRecords = await dataStore.listScenarios(currentPlan.caseVersionId);
  auditRecords = await dataStore.listAuditEvents(currentPlan.caseVersionId);
  closeModal("scenario-editor-modal");
  statusMessage = existing ? "Szenario mit aktuellen Annahmen aktualisiert" : "Szenario gespeichert";
  renderAll();
  scheduleOneDriveSync();
}

async function applyScenario(scenarioId) {
  const scenario = scenarioRecords.find((entry) => entry.id === scenarioId);
  if (!scenario) return;
  rememberHistory();
  currentPlan = planWithScenario(currentPlan, scenario);
  await dataStore.addAuditEvent(currentPlan.caseVersionId, "scenario.applied", `Szenario angewendet: ${scenario.name}`, { scenarioId });
  auditRecords = await dataStore.listAuditEvents(currentPlan.caseVersionId);
  statusMessage = `Szenario angewendet: ${scenario.name}`;
  renderAll();
}

async function duplicateScenario(scenarioId) {
  const scenario = scenarioRecords.find((entry) => entry.id === scenarioId);
  if (!scenario) return;
  await dataStore.saveScenario(currentPlan.caseVersionId, { ...scenario, id: null, name: `${scenario.name} – Kopie` });
  scenarioRecords = await dataStore.listScenarios(currentPlan.caseVersionId);
  auditRecords = await dataStore.listAuditEvents(currentPlan.caseVersionId);
  statusMessage = "Szenario kopiert";
  renderAll();
  scheduleOneDriveSync();
}

function openDeleteScenarioDialog(scenarioId) {
  const scenario = scenarioRecords.find((entry) => entry.id === scenarioId);
  if (!scenario) return;
  closeModal("scenario-delete-modal");
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="scenario-delete-modal"><section class="modal-card compact-modal" role="dialog" aria-modal="true"><p class="eyebrow">Szenarioverwaltung</p><h2>„${escapeHtml(scenario.name)}“ löschen?</h2><p>Die Kundenakte und gespeicherten Planversionen bleiben unverändert.</p><div class="modal-actions"><button class="secondary" data-action="scenario-delete-cancel">Abbrechen</button><button class="danger" data-confirm-delete-scenario="${escapeHtml(scenario.id)}">Szenario löschen</button></div></section></div>`);
}

async function downloadHistoricalExport(exportId) {
  const record = await dataStore.getExport(exportId);
  if (!record?.content) {
    statusMessage = "Der Dateiinhalt ist in diesem Speicherfallback nicht verfügbar";
    setText("status", statusMessage);
    return;
  }
  downloadFile(record.filename, record.content, record.mimeType);
  await dataStore.addAuditEvent(currentPlan.caseVersionId, "export.downloaded", `Export erneut geladen: ${record.filename}`, { exportId });
  auditRecords = await dataStore.listAuditEvents(currentPlan.caseVersionId);
  statusMessage = "Historischen Export erneut geladen";
  renderVersioning();
  setText("status", statusMessage);
}

function openDeleteExportDialog(exportId) {
  const record = exportRecords.find((entry) => entry.id === exportId);
  if (!record) return;
  closeModal("export-delete-modal");
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="export-delete-modal"><section class="modal-card compact-modal" role="dialog" aria-modal="true"><p class="eyebrow">Exportverlauf</p><h2>Export löschen?</h2><p><strong>${escapeHtml(record.filename)}</strong> wird aus dem lokalen Verlauf entfernt. Die gespeicherte Planversion bleibt erhalten.</p><div class="modal-actions"><button class="secondary" data-action="export-delete-cancel">Abbrechen</button><button class="danger" data-confirm-delete-export="${escapeHtml(record.id)}">Export löschen</button></div></section></div>`);
}

async function exportWorkspaceBackup() {
  const backup = await dataStore.exportWorkspace();
  const filename = `finanzplanung-arbeitsplatz-${new Date().toISOString().slice(0, 10)}.json`;
  downloadFile(filename, JSON.stringify(backup, null, 2), "application/json");
  await dataStore.addAuditEvent(currentPlan.caseVersionId, "workspace.exported", "Vollständige Arbeitsplatzsicherung erstellt", { caseCount: backup.manifest.caseCount });
  auditRecords = await dataStore.listAuditEvents(currentPlan.caseVersionId);
  statusMessage = "Arbeitsplatzsicherung erstellt";
  renderVersioning();
  setText("status", statusMessage);
}

async function importWorkspaceFile(file) {
  const payload = JSON.parse(await file.text());
  const result = await dataStore.importWorkspace(payload);
  caseRecords = await dataStore.listCases({ includeArchived: true });
  statusMessage = `${result.importedCases} fiktive Akten eingelesen${result.conflicts.length ? ` · ${result.conflicts.length} Konflikt(e) nicht überschrieben` : ""}`;
  if (result.conflicts.length) showSyncNotice(`<strong>Importkonflikt:</strong> ${result.conflicts.map((conflict) => escapeHtml(conflict.displayName || conflict.caseId)).join(", ")} wurde nicht überschrieben.`, "conflict");
  renderCustomers();
  setText("status", statusMessage);
}

function currentOneDriveConfig(config = {}) {
  const bundledConfig = globalThis.FINANZPLANER_CLOUD_CONFIG || {};
  return normalizeOneDriveConfig({ ...bundledConfig, ...config, redirectUri: "" }, globalThis.location);
}

function showOneDriveNotice(message, kind = "info") {
  const notice = document.getElementById("onedrive-sync-notice");
  if (!notice) return;
  notice.hidden = false;
  notice.className = `notice sync-${kind}`;
  notice.innerHTML = message;
}

function renderOneDriveSyncState() {
  const status = oneDriveSync?.getStatus() || { configured: isOneDriveConfigReady(oneDriveSyncConfig || {}), connected: false, redirectUri: currentOneDriveConfig(oneDriveSyncConfig || {}).redirectUri };
  const statusLabel = oneDriveSyncBusy ? "Abgleich läuft" : status.connected ? "Aktiv" : status.configured ? "Bereit zur Anmeldung" : "Nicht eingerichtet";
  const accountLabel = status.accountName || status.accountUsername || "Nicht angemeldet";
  const lastSyncLabel = oneDriveSyncState?.synchronizedAt ? formatDateTime(oneDriveSyncState.synchronizedAt) : "Noch nie";
  const lastResult = oneDriveSyncState?.synchronizedAt
    ? `${oneDriveSyncState.uploaded ? "Cloud aktualisiert" : "Bereits aktuell"}${oneDriveSyncState.conflicts ? ` · ${oneDriveSyncState.conflicts} Stand gesichert` : ""}`
    : oneDriveSyncMessage;
  setText("onedrive-summary-status", statusLabel);
  setText("onedrive-summary-account", accountLabel);
  setText("onedrive-summary-last", oneDriveSyncState?.synchronizedAt ? `Zuletzt ${lastSyncLabel}` : oneDriveSyncMessage);
  setText("onedrive-account-name", accountLabel);
  setText("onedrive-account-username", status.accountUsername || "–");
  setText("onedrive-last-sync", lastSyncLabel);
  setText("onedrive-last-result", lastResult);
  const recordStatus = document.getElementById("onedrive-record-status");
  if (recordStatus) {
    recordStatus.className = `record-status ${oneDriveSyncBusy ? "syncing" : status.connected ? "active" : "inactive"}`;
    recordStatus.innerHTML = `<i></i> ${statusLabel}`;
  }
  const signInButton = document.querySelector('[data-action="onedrive-sign-in"]');
  const syncButton = document.querySelector('[data-action="onedrive-sync-now"]');
  const signOutButton = document.querySelector('[data-action="onedrive-sign-out"]');
  if (signInButton) { signInButton.disabled = oneDriveSyncBusy; signInButton.textContent = status.connected ? "Microsoft-Konto wechseln" : "Mit Microsoft verbinden"; }
  if (syncButton) syncButton.disabled = oneDriveSyncBusy || !status.connected;
  if (signOutButton) signOutButton.disabled = oneDriveSyncBusy || !status.connected;
  const clientIdInput = document.getElementById("onedrive-client-id");
  const tenantIdInput = document.getElementById("onedrive-tenant-id");
  const redirectInput = document.getElementById("onedrive-redirect-uri");
  if (clientIdInput && document.activeElement !== clientIdInput) clientIdInput.value = oneDriveSyncConfig?.clientId || "";
  if (tenantIdInput && document.activeElement !== tenantIdInput) tenantIdInput.value = oneDriveSyncConfig?.tenantId || "organizations";
  if (redirectInput) redirectInput.value = status.redirectUri || currentOneDriveConfig(oneDriveSyncConfig || {}).redirectUri;
}

async function initializeOneDriveSync({ syncOnStart = false } = {}) {
  const storedConfig = await dataStore.getSetting("oneDriveSyncConfig", {});
  oneDriveSyncConfig = currentOneDriveConfig(storedConfig);
  oneDriveSyncState = await dataStore.getSetting("oneDriveSyncState", null);
  oneDriveSync = new OneDriveWorkspaceSync({ dataStore });
  try {
    const status = await oneDriveSync.initialize(oneDriveSyncConfig);
    if (syncOnStart && status.connected && navigator.onLine !== false) {
      oneDriveSyncBusy = true;
      oneDriveSyncMessage = "OneDrive wird beim Start abgeglichen …";
      const result = await oneDriveSync.sync();
      oneDriveSyncState = result;
      oneDriveSyncMessage = result.conflicts ? "Abgleich abgeschlossen; abweichender Stand wurde bewahrt" : "OneDrive-Abgleich abgeschlossen";
    } else if (status.connected) oneDriveSyncMessage = "Microsoft-Konto verbunden";
    else if (status.configured) oneDriveSyncMessage = "Einmal mit Microsoft anmelden";
    else oneDriveSyncMessage = "Einmalige Einrichtung erforderlich";
  } catch (error) {
    oneDriveSyncMessage = error?.code === "interaction_required" ? "Microsoft-Anmeldung erneuern" : `Cloud-Abgleich pausiert: ${error.message}`;
  } finally {
    oneDriveSyncBusy = false;
  }
}

async function saveOneDriveConfig() {
  const candidate = currentOneDriveConfig({
    clientId: document.getElementById("onedrive-client-id")?.value,
    tenantId: document.getElementById("onedrive-tenant-id")?.value
  });
  if (!isOneDriveConfigReady(candidate)) {
    showOneDriveNotice("Bitte eine gültige Microsoft Anwendungs-ID eintragen. Diese wird einmalig bei Microsoft Entra für den Finanzplaner angelegt.", "conflict");
    return;
  }
  oneDriveSyncConfig = candidate;
  await dataStore.setSetting("oneDriveSyncConfig", oneDriveSyncConfig);
  await initializeOneDriveSync();
  oneDriveSyncMessage = "Einrichtung gespeichert · Microsoft-Anmeldung ist bereit";
  showOneDriveNotice("Einrichtung gespeichert. Jetzt kann das persönliche Microsoft-Konto verbunden werden.", "success");
  renderOneDriveSyncState();
}

async function runOneDriveSync({ interactive = false, reloadCurrentCase = false, silent = false } = {}) {
  if (oneDriveSyncPromise) return oneDriveSyncPromise;
  if (!oneDriveSync?.getStatus().connected) {
    if (!silent) showOneDriveNotice("Bitte zuerst das persönliche Microsoft-Konto verbinden.", "conflict");
    return null;
  }
  clearTimeout(oneDriveSyncTimer);
  oneDriveSyncTimer = null;
  oneDriveSyncBusy = true;
  oneDriveSyncMessage = "Sicherer OneDrive-Abgleich läuft …";
  renderOneDriveSyncState();
  oneDriveSyncPromise = (async () => {
    if (currentPlan) await flushPendingDraft();
    const result = await oneDriveSync.sync({ interactive, onProgress: (phase) => {
      oneDriveSyncMessage = phase === "upload" ? "Änderungen werden zu OneDrive übertragen …" : phase === "retry" ? "Neuer Cloud-Stand erkannt · Abgleich wird wiederholt …" : "OneDrive wird geprüft …";
      renderOneDriveSyncState();
    } });
    oneDriveSyncState = result;
    oneDriveSyncMessage = result.mergeResult.conflicts.length ? "Abgleich abgeschlossen · abweichender Stand wurde als Version bewahrt" : "Alle Geräte sind auf demselben Stand";
    if (reloadCurrentCase && currentPlan?.caseVersionId) {
      const record = await dataStore.getCase(currentPlan.caseVersionId);
      if (record) {
        const draft = await dataStore.getDraft(record.id);
        const useDraft = draft && String(draft.updatedAt || "") > String(record.updatedAt || "");
        currentPlan = normalizePlan(useDraft ? draft.plan : record.plan);
        currentRecordHash = record.contentHash;
        lastPersistedPlan = serializeComparablePlan(record.plan);
      }
      await refreshRepositoryState();
    }
    if (!silent) {
      const conflictText = result.mergeResult.conflicts.length ? ` ${result.mergeResult.conflicts.length} abweichende(r) Stand/Stände wurden zusätzlich als Version gesichert.` : "";
      showOneDriveNotice(`OneDrive-Abgleich abgeschlossen.${conflictText}`, result.mergeResult.conflicts.length ? "conflict" : "success");
    }
    statusMessage = "OneDrive-Abgleich abgeschlossen";
    if (reloadCurrentCase) renderAll(); else { renderOneDriveSyncState(); setText("status", statusMessage); }
    return result;
  })().catch((error) => {
    oneDriveSyncMessage = error?.code === "interaction_required" ? "Microsoft-Anmeldung erneuern" : `Abgleich pausiert: ${error.message}`;
    if (!silent) showOneDriveNotice(escapeHtml(oneDriveSyncMessage), "conflict");
    throw error;
  }).finally(() => {
    oneDriveSyncBusy = false;
    oneDriveSyncPromise = null;
    renderOneDriveSyncState();
  });
  return oneDriveSyncPromise;
}

function scheduleOneDriveSync(delay = 4000) {
  if (!oneDriveSync?.getStatus().connected || oneDriveSyncBusy || navigator.onLine === false) return;
  clearTimeout(oneDriveSyncTimer);
  oneDriveSyncTimer = setTimeout(() => {
    oneDriveSyncTimer = null;
    runOneDriveSync({ silent: true }).catch(() => {});
  }, delay);
}

async function connectOneDrive() {
  if (!isOneDriveConfigReady(oneDriveSyncConfig || {})) {
    const details = document.querySelector(".cloud-config-disclosure");
    if (details) details.open = true;
    showOneDriveNotice("Vor der ersten Anmeldung muss die Microsoft Anwendungs-ID einmalig eingetragen werden.", "conflict");
    return;
  }
  oneDriveSyncBusy = true;
  renderOneDriveSyncState();
  try {
    await oneDriveSync.signIn();
    oneDriveSyncMessage = "Microsoft-Konto verbunden";
  } finally {
    oneDriveSyncBusy = false;
  }
  await runOneDriveSync({ interactive: true, reloadCurrentCase: true });
}

async function disconnectOneDrive() {
  oneDriveSyncBusy = true;
  renderOneDriveSyncState();
  try {
    await oneDriveSync?.signOut();
    oneDriveSyncMessage = "Microsoft-Verbindung auf diesem Gerät gelöst";
    showOneDriveNotice("Die Verbindung wurde nur auf diesem Gerät gelöst. Die OneDrive-Sicherungsdatei bleibt erhalten.", "success");
  } finally {
    oneDriveSyncBusy = false;
    renderOneDriveSyncState();
  }
}

function renderSyncState() {
  setText("sync-status", syncMessage);
  setText("sync-directory-name", syncDirectoryHandle?.name || (supportsFolderSync() ? "Kein Ordner gewählt" : "Browser nicht unterstützt"));
  const status = document.getElementById("sync-record-status");
  if (status) status.innerHTML = `<i></i> ${syncDirectoryHandle ? "Ordner verbunden" : "Lokal getrennt"}`;
  const body = document.getElementById("remote-case-body");
  if (!body) return;
  body.innerHTML = remoteCaseRecords.map((record) => `<tr class="${record.caseId === currentPlan.caseVersionId ? "active-record" : ""}"><td><strong>${escapeHtml(record.displayName || record.caseId)}</strong><small>${escapeHtml(record.caseLabel || record.caseId)}</small></td><td>v${record.versionNumber || "–"}</td><td><code>${escapeHtml(String(record.contentHash || "").slice(0, 12))}</code></td><td>${escapeHtml(formatDateTime(record.synchronizedAt))}</td><td><button class="secondary" data-open-remote-case="${escapeHtml(record.caseId)}">Prüfen</button></td></tr>`).join("") || `<tr><td colspan="5">${syncDirectoryHandle ? "Im gewählten Ordner liegen noch keine Finanzplanungs-Pakete." : "Noch kein Synchronisationsordner verbunden."}</td></tr>`;
}

function renderAdvisorProfile() {
  if (!advisorProfile) return;
  const displayName = document.getElementById("advisor-display-name");
  const organization = document.getElementById("advisor-organization");
  const installationId = document.getElementById("advisor-installation-id");
  if (displayName) displayName.value = advisorProfile.displayName || "Lokaler Berater";
  if (organization) organization.value = advisorProfile.organization || "";
  if (installationId) installationId.value = advisorProfile.installationId;
}

async function saveAdvisorProfile() {
  advisorProfile.displayName = document.getElementById("advisor-display-name").value.trim() || "Lokaler Berater";
  advisorProfile.organization = document.getElementById("advisor-organization").value.trim();
  advisorProfile.updatedAt = new Date().toISOString();
  await dataStore.setSetting("advisorProfile", advisorProfile);
  await dataStore.addAuditEvent(currentPlan.caseVersionId, "advisor.profile.updated", "Lokales Beraterprofil aktualisiert", { installationId: advisorProfile.installationId });
  auditRecords = await dataStore.listAuditEvents(currentPlan.caseVersionId);
  statusMessage = "Lokales Beraterprofil gespeichert";
  renderVersioning();
  setText("status", statusMessage);
}

async function refreshRemoteCases() {
  if (!syncDirectoryHandle) {
    remoteCaseRecords = [];
    syncMessage = "Nicht verbunden";
    renderSyncState();
    return;
  }
  remoteCaseRecords = await listDirectoryCases(syncDirectoryHandle);
  syncMessage = `${remoteCaseRecords.length} externe Akte${remoteCaseRecords.length === 1 ? "" : "n"}`;
  renderSyncState();
}

function showSyncNotice(message, kind = "info") {
  const notice = document.getElementById("sync-conflict-notice");
  if (!notice) return;
  notice.hidden = false;
  notice.className = `notice sync-${kind}`;
  notice.innerHTML = message;
}

async function connectSyncFolder() {
  syncDirectoryHandle = await chooseSyncDirectory();
  try { await dataStore.setSetting("syncDirectoryHandle", syncDirectoryHandle); } catch { statusMessage = "Ordner verbunden; die Berechtigung muss nach einem Neustart eventuell erneuert werden"; }
  await refreshRemoteCases();
  await dataStore.addAuditEvent(currentPlan.caseVersionId, "sync.folder.connected", `Synchronisationsordner verbunden: ${syncDirectoryHandle.name}`, {});
  auditRecords = await dataStore.listAuditEvents(currentPlan.caseVersionId);
  statusMessage = `OneDrive-/SharePoint-Ordner verbunden: ${syncDirectoryHandle.name}`;
  showSyncNotice("Ordner verbunden. Die lokale Datenbank bleibt führend; gesicherte Versionen werden als eigenständige Pakete abgelegt.", "success");
  renderVersioning();
  setText("status", statusMessage);
}

async function syncCurrentCase() {
  if (!syncDirectoryHandle) throw new Error("Bitte zuerst einen synchronisierten Ordner auswählen");
  if (serializeComparablePlan(currentPlan) !== lastPersistedPlan) throw new Error("Vor der externen Sicherung muss der aktuelle Entwurf als Version gespeichert werden");
  try {
    const result = await syncCaseToDirectory(syncDirectoryHandle, currentPlan);
    await dataStore.addAuditEvent(currentPlan.caseVersionId, "sync.case.uploaded", `Version ${currentPlan.versionNumber} extern gesichert`, { contentHash: result.manifest.contentHash, filename: result.filename });
    await dataStore.setSetting(`lastSync:${currentPlan.caseVersionId}`, result.manifest);
    auditRecords = await dataStore.listAuditEvents(currentPlan.caseVersionId);
    await refreshRemoteCases();
    statusMessage = `Version ${currentPlan.versionNumber} im synchronisierten Ordner gesichert`;
    showSyncNotice(`Erfolgreich gesichert: <strong>v${currentPlan.versionNumber}</strong> · Prüfsumme <code>${escapeHtml(result.manifest.contentHash.slice(0, 16))}</code>`, "success");
    renderVersioning();
    setText("status", statusMessage);
  } catch (error) {
    if (error instanceof SyncConflictError) {
      showSyncNotice(`<strong>Konflikt erkannt.</strong> ${escapeHtml(error.message)}. Es wurde nichts überschrieben. Prüfe zuerst den externen Stand.`, "conflict");
      statusMessage = "Synchronisationskonflikt – kein Überschreiben durchgeführt";
      setText("status", statusMessage);
      return;
    }
    throw error;
  }
}

function openRemoteComparison(remote) {
  closeModal("remote-compare-modal");
  const remoteResult = calculatePlan(normalizePlan(remote.plan));
  const metrics = [
    ["Nettovermögen", currentResult.balance.netWorth, remoteResult.balance.netWorth],
    ["Ø Monats-Cashflow", currentResult.cashflow.averageCashflow, remoteResult.cashflow.averageCashflow],
    ["FID-Rohwert", currentResult.forecast.fidRaw, remoteResult.forecast.fidRaw],
    ["Verbindlichkeiten", currentResult.balance.liabilities, remoteResult.balance.liabilities]
  ];
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="remote-compare-modal"><section class="modal-card wide-modal" role="dialog" aria-modal="true"><div class="panel-heading"><div><p class="eyebrow">Externer Versionsvergleich</p><h2>Lokale Version ${currentPlan.versionNumber} gegen extern v${remote.manifest.versionNumber}</h2><p class="panel-lead">Keine Seite wird automatisch überschrieben.</p></div><button class="icon-button modal-close" data-action="remote-compare-close">×</button></div><div class="comparison-table"><div class="comparison-header"><span>Kennzahl</span><strong>Lokal</strong><strong>Extern</strong><em>Differenz</em></div>${metrics.map(([label, localValue, remoteValue]) => { const difference = Number(remoteValue || 0) - Number(localValue || 0); return `<div><span>${escapeHtml(label)}</span><strong>${formatEuro(localValue)}</strong><strong>${formatEuro(remoteValue)}</strong><em class="${difference >= 0 ? "positive" : "negative"}">${difference >= 0 ? "+" : ""}${formatEuro(difference)}</em></div>`; }).join("")}</div><div class="sync-manifest-details"><span>Lokal: <code>${escapeHtml(String(caseRecords.find((record) => record.id === currentPlan.caseVersionId)?.contentHash || "").slice(0, 16))}</code></span><span>Extern: <code>${escapeHtml(String(remote.manifest.contentHash || "").slice(0, 16))}</code></span></div><div class="modal-actions"><button class="secondary" data-action="remote-compare-close">Schließen</button><button data-import-remote-case="${escapeHtml(remote.manifest.caseId)}">Externen Stand als neue lokale Version übernehmen</button></div></section></div>`);
}

async function inspectRemoteCase(caseId = currentPlan.caseVersionId) {
  if (!syncDirectoryHandle) throw new Error("Bitte zuerst einen synchronisierten Ordner auswählen");
  const remote = await readCaseFromDirectory(syncDirectoryHandle, caseId);
  if (caseId === currentPlan.caseVersionId) {
    openRemoteComparison(remote);
    return;
  }
  const existing = await dataStore.getCase(caseId);
  if (existing) {
    currentPlan = normalizePlan(existing.plan);
    lastPersistedPlan = serializeComparablePlan(existing.plan);
    await refreshRepositoryState();
    openRemoteComparison(remote);
    return;
  }
  const saved = await dataStore.saveCase(remote.plan, { expectedContentHash: null, preserveVersion: true, action: "sync.case.imported", summary: "Externe fiktive Akte eingelesen" });
  await openCase(saved.plan.caseVersionId, "customer");
  statusMessage = "Externe fiktive Akte lokal eingelesen";
  renderAll();
}

async function importRemoteCurrentCase(caseId) {
  const remote = await readCaseFromDirectory(syncDirectoryHandle, caseId);
  const saved = await dataStore.saveCase(remote.plan, { expectedContentHash: currentRecordHash, action: "sync.remote.restored", summary: `Externen Stand v${remote.manifest.versionNumber} übernommen`, metadata: { remoteHash: remote.manifest.contentHash } });
  currentPlan = normalizePlan(saved.plan);
  lastPersistedPlan = serializeComparablePlan(currentPlan);
  closeModal("remote-compare-modal");
  await refreshRepositoryState();
  statusMessage = `Externer Stand als neue lokale Version ${currentPlan.versionNumber} übernommen`;
  renderAll();
}

async function syncWorkspaceBackup() {
  if (!syncDirectoryHandle) throw new Error("Bitte zuerst einen synchronisierten Ordner auswählen");
  const backup = await dataStore.exportWorkspace();
  const result = await writeWorkspaceBackup(syncDirectoryHandle, backup);
  await dataStore.addAuditEvent(currentPlan.caseVersionId, "sync.workspace.backup", `Arbeitsplatzsicherung extern erstellt: ${result.filename}`, { caseCount: backup.manifest.caseCount });
  auditRecords = await dataStore.listAuditEvents(currentPlan.caseVersionId);
  statusMessage = "Arbeitsplatzsicherung im synchronisierten Ordner erstellt";
  showSyncNotice(`Arbeitsplatzsicherung <strong>${escapeHtml(result.filename)}</strong> wurde geschrieben.`, "success");
  renderVersioning();
  setText("status", statusMessage);
}

function toggleMenuDrawer() {
  const existing = document.getElementById("menu-drawer");
  if (existing) { existing.remove(); return; }
  const drawer = document.createElement("div");
  drawer.id = "menu-drawer";
  drawer.className = "menu-drawer-backdrop";
  const panel = document.createElement("aside");
  panel.className = "menu-drawer-panel";
  panel.innerHTML = `<div class="panel-heading"><div><p class="eyebrow">Navigation</p><h2>Menü</h2><p class="panel-lead">${escapeHtml(currentPlan.customer.displayName)} · ${escapeHtml(currentPlan.customer.caseLabel || "Fiktive Arbeitskopie")}</p></div><button class="icon-button" data-action="toggle-menu" aria-label="Schließen">×</button></div><div class="menu-drawer-status"><strong>Lokale Akte</strong><span>Version ${currentPlan.versionNumber} · ${currentPlan.updatedAt ? "gespeichert" : "Entwurf"}</span></div>`;
  const navigation = document.querySelector("nav[aria-label='Module']")?.cloneNode(true);
  if (navigation) { navigation.classList.add("drawer-navigation"); panel.appendChild(navigation); }
  drawer.appendChild(panel);
  document.body.appendChild(drawer);
}

function ensureMenuButton() {
  const actionBar = document.querySelector(".global-action-bar");
  if (actionBar && !actionBar.querySelector("[data-action='toggle-menu']")) actionBar.insertAdjacentHTML("afterbegin", "<button class='secondary' data-action='toggle-menu'>Menü öffnen</button>");
}

function ensureInfoButtons() {
  const headings = [
    ["Vermögenswerte", "wealth"],
    ["Vermögensentwicklung", "forecast"],
    ["Forecast & FID", "fid"],
    ["Forecast-Tabelle", "table"],
    ["FID Score & Szenarioansicht", "flags"],
    ["Zukünftiges Gesamtvermögen", "future-wealth"]
  ];
  document.querySelectorAll("h2, h3").forEach((heading) => {
    const match = headings.find(([label]) => heading.textContent.includes(label));
    if (match && !heading.querySelector(".info-button")) heading.insertAdjacentHTML("beforeend", " <button class=\"info-button\" data-info-key=\"" + match[1] + "\" aria-label=\"Informationen\">i</button>");
  });
}

function renderAll() {
  currentPlan = normalizePlan(currentPlan);
  currentResult = calculatePlan(currentPlan);
  if (currentPlan.forecastSettings.withdrawalMode === "desired-budget" && currentPlan.forecastSettings.desiredMonthlyBudget <= 0 && currentResult.forecast.desiredMonthlyBudget > 0) {
    currentPlan.forecastSettings.desiredMonthlyBudget = currentResult.forecast.desiredMonthlyBudget;
    currentResult = calculatePlan(currentPlan);
  }
  ensureForecastGoalInputs();
  document.documentElement.style.setProperty("--font-scale", String(currentPlan.uiSettings.fontScale || 1));
  document.getElementById("withdrawal-mode").value = currentPlan.forecastSettings.withdrawalMode;
  document.getElementById("desired-monthly-budget").value = currentPlan.forecastSettings.desiredMonthlyBudget || currentResult.forecast.desiredMonthlyBudget || 0;
  document.getElementById("protected-liquidity-reserve").value = currentPlan.forecastSettings.protectedLiquidityReserve || 0;
  document.getElementById("withdrawal-years").value = currentPlan.forecastSettings.withdrawalYears || 1;
  document.getElementById("withdrawal-interest-rate").value = roundMoney(Number(currentPlan.forecastSettings.withdrawalInterestRate || 0) * 100);
  document.getElementById("one-time-fresh-money").value = currentPlan.forecastSettings.freshMoney.oneTime || 0;
  document.getElementById("monthly-fresh-money").value = currentPlan.forecastSettings.freshMoney.monthly || 0;
  document.getElementById("projection-start-date").value = String(currentPlan.forecastSettings.projectionStartDate || "").slice(0, 7);
  document.getElementById("forecast-year").value = currentPlan.forecastSettings.forecastYear || new Date().getFullYear();
  document.getElementById("forecast-include-properties").checked = currentPlan.forecastSettings.includeProperties !== false;
  document.getElementById("forecast-show-blue").checked = currentPlan.forecastSettings.showBlue !== false;
  document.getElementById("forecast-show-red").checked = currentPlan.forecastSettings.showRed !== false;
  document.getElementById("forecast-show-table").checked = currentPlan.forecastSettings.showTable !== false;
  document.getElementById("option-show-euro").checked = currentPlan.uiSettings.showEuro !== false;
  document.getElementById("option-show-zero").checked = currentPlan.uiSettings.showZero !== false;
  document.getElementById("option-show-hints").checked = currentPlan.uiSettings.showHints !== false;
  document.getElementById("option-show-shares").checked = currentPlan.uiSettings.showShares !== false;
  document.getElementById("option-font-scale").value = String(currentPlan.uiSettings.fontScale || 1);
  renderDashboard();
  renderIncomeTable();
  renderAssetTable();
  renderLoanTable();
  renderLiquidity();
  renderProperties();
  renderSavings();
  renderRisk();
  renderTracking();
  renderAnalysis();
  renderForecast();
  renderSimulation();
  renderFutureDistribution();
  renderCustomer();
  renderCustomers();
  renderNotes();
  renderVersioning();
  renderScenarios();
  renderExportHistory();
  renderSyncState();
  renderOneDriveSyncState();
  renderAdvisorProfile();
  renderValidationStatus();
  ensureMenuButton();
  ensureInfoButtons();
  setText("access-version", `Version ${currentPlan.versionNumber}`);
  updateHistoryButtons();
  scheduleDraftSave();
}

function applyInputs() {
  currentPlan.forecastSettings.withdrawalMode = document.getElementById("withdrawal-mode").value === "automatic" ? "automatic" : "desired-budget";
  currentPlan.forecastSettings.desiredMonthlyBudget = Math.max(0, parseNumber(document.getElementById("desired-monthly-budget").value));
  currentPlan.forecastSettings.protectedLiquidityReserve = Math.max(0, parseNumber(document.getElementById("protected-liquidity-reserve").value));
  currentPlan.forecastSettings.withdrawalYears = Math.max(1, parseNumber(document.getElementById("withdrawal-years").value));
  currentPlan.forecastSettings.withdrawalInterestRate = parseNumber(document.getElementById("withdrawal-interest-rate").value) / 100;
  setFreedomTarget(parseNumber(document.getElementById("forecast-year").value), currentPlan.forecastSettings.fidMonth || 0);
  currentPlan.forecastSettings.includeProperties = document.getElementById("forecast-include-properties").checked;
  currentPlan.forecastSettings.showBlue = document.getElementById("forecast-show-blue").checked;
  currentPlan.forecastSettings.showRed = document.getElementById("forecast-show-red").checked;
  currentPlan.forecastSettings.showTable = document.getElementById("forecast-show-table").checked;
  currentPlan.forecastSettings.tableYears = Math.max(1, Math.min(70, parseNumber(document.getElementById("forecast-table-years")?.value || currentPlan.forecastSettings.withdrawalYears || 10)));
  currentPlan.forecastSettings.tablePeriod = document.getElementById("forecast-table-period")?.value === "yearly" ? "yearly" : "monthly";
  currentPlan.forecastSettings.ignoreRentExpiry = document.getElementById("forecast-ignore-rent-expiry").checked;
  setPensionTargetByAge(parseNumber(document.getElementById("pension-entry-age").value));
  currentPlan.forecastSettings.pensionSettings.monthlyIncome = parseNumber(document.getElementById("pension-monthly-income").value);
  currentPlan.forecastSettings.pensionSettings.fixedIncome = parseNumber(document.getElementById("fixed-pension-income").value);
  currentPlan.forecastSettings.pensionSettings.monthlyContribution = parseNumber(document.getElementById("pension-monthly-contribution").value);
  const oneTimeFreshMoney = parseNumber(document.getElementById("one-time-fresh-money").value);
  const monthlyFreshMoney = parseNumber(document.getElementById("monthly-fresh-money").value);
  const freshMoneyTarget = currentPlan.forecastSettings.freshMoney.targetType || "liquidity";
  const allocatedOneTime = sumObjectValues(currentPlan.forecastSettings.freshMoney.byType?.oneTime);
  const allocatedMonthly = sumObjectValues(currentPlan.forecastSettings.freshMoney.byType?.monthly);
  currentPlan.forecastSettings.freshMoney.oneTime = oneTimeFreshMoney;
  currentPlan.forecastSettings.freshMoney.monthly = monthlyFreshMoney;
  if (roundMoney(allocatedOneTime) !== roundMoney(oneTimeFreshMoney)) currentPlan.forecastSettings.freshMoney.byType.oneTime = oneTimeFreshMoney ? { [freshMoneyTarget]: oneTimeFreshMoney } : {};
  if (roundMoney(allocatedMonthly) !== roundMoney(monthlyFreshMoney)) currentPlan.forecastSettings.freshMoney.byType.monthly = monthlyFreshMoney ? { [freshMoneyTarget]: monthlyFreshMoney } : {};
  currentPlan.forecastSettings.annualReturns = currentPlan.forecastSettings.annualReturns || {};
  document.querySelectorAll("[data-return-type]").forEach((input) => { currentPlan.forecastSettings.annualReturns[input.dataset.returnType] = parseNumber(input.value) / 100; });
  currentPlan.savingsSettings.targetRate = parseNumber(document.getElementById("savings-target-rate").value);
  currentPlan.savingsSettings.targetAmount = parseNumber(document.getElementById("savings-target-amount").value);
  currentPlan.incomeExpense.taxRate = parseNumber(document.getElementById("tax-rate").value) / 100;
  currentPlan.incomeExpense.monthlyDepreciation = parseNumber(document.getElementById("monthly-depreciation").value);
  currentPlan.riskSettings.deathNeedYears = parseNumber(document.getElementById("risk-death-years")?.value ?? currentPlan.riskSettings.deathNeedYears);
  currentPlan.riskSettings.additionalDeathNeed = parseNumber(document.getElementById("risk-additional-death")?.value ?? currentPlan.riskSettings.additionalDeathNeed);
  currentPlan.riskSettings.disabilityNeedPercent = parseNumber(document.getElementById("risk-disability-percent")?.value ?? currentPlan.riskSettings.disabilityNeedPercent);
  currentPlan.riskSettings.disabilityMinimumNeed = parseNumber(document.getElementById("risk-disability-minimum")?.value ?? currentPlan.riskSettings.disabilityMinimumNeed);
  currentPlan.riskSettings.includeLiabilitiesInDeathNeed = document.getElementById("risk-include-debt")?.checked === true;
  currentPlan.riskSettings.offsetPositiveNetWorth = document.getElementById("risk-offset-assets")?.checked !== false;
  currentPlan.uiSettings.showEuro = document.getElementById("option-show-euro").checked;
  currentPlan.uiSettings.showZero = document.getElementById("option-show-zero").checked;
  currentPlan.uiSettings.showHints = document.getElementById("option-show-hints").checked;
  currentPlan.uiSettings.showShares = document.getElementById("option-show-shares").checked;
  currentPlan.uiSettings.fontScale = parseNumber(document.getElementById("option-font-scale").value) || 1;
}

async function saveLocal() {
  clearTimeout(draftSaveTimer);
  draftSaveTimer = null;
  if (draftSavePromise) await draftSavePromise;
  applyInputs();
  currentPlan.advisorId = advisorProfile?.installationId || currentPlan.advisorId || null;
  const saved = await dataStore.saveCase(currentPlan, { expectedContentHash: currentRecordHash, action: "case.saved", summary: "Planstand manuell gespeichert" });
  currentPlan = normalizePlan(saved.plan);
  currentRecordHash = saved.record.contentHash;
  lastPersistedPlan = serializeComparablePlan(currentPlan);
  await refreshRepositoryState();
  statusMessage = `Lokal gespeichert · Version ${currentPlan.versionNumber}`;
  renderAll();
  setText("draft-status", "Gespeicherte Version · kein offener Entwurf");
  scheduleOneDriveSync();
}

function downloadFile(filename, content, mimeType) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return blob;
}

async function prepareExportSnapshot() {
  applyInputs();
  currentResult = calculatePlan(currentPlan);
  const plan = clone(currentPlan);
  const snapshotHash = await calculateContentHash(plan);
  const snapshotState = serializeComparablePlan(currentPlan) === lastPersistedPlan ? "saved" : "draft";
  const filenameToken = `v${currentPlan.versionNumber}${snapshotState === "draft" ? `-entwurf-${snapshotHash.slice(0, 8)}` : ""}`;
  return { plan, result: currentResult, snapshotHash, snapshotState, filenameToken };
}

async function downloadAndRecord(type, filename, content, mimeType, snapshot) {
  const blob = downloadFile(filename, content, mimeType);
  const contentHash = await calculateContentHash({ filename, size: blob.size, snapshotHash: snapshot.snapshotHash, payload: typeof content === "string" ? content : Array.from(new Uint8Array(await blob.arrayBuffer())) });
  await dataStore.recordExport(currentPlan.caseVersionId, { type, filename, mimeType, size: blob.size, contentHash, snapshotHash: snapshot.snapshotHash, snapshotState: snapshot.snapshotState, content: blob, versionNumber: currentPlan.versionNumber });
  exportRecords = await dataStore.listExports(currentPlan.caseVersionId);
  renderExportHistory();
  return blob;
}

async function exportPlan() {
  const snapshot = await prepareExportSnapshot();
  await downloadAndRecord("json", `${currentPlan.caseVersionId}-${snapshot.filenameToken}.json`, JSON.stringify(snapshot.plan, null, 2), "application/json", snapshot);
  statusMessage = `JSON-${snapshot.snapshotState === "draft" ? "Entwurfssnapshot" : "Versionssnapshot"} erstellt und protokolliert`;
  setText("status", statusMessage);
}

async function exportPackage() {
  const snapshot = await prepareExportSnapshot();
  const packageData = await createCustomerPackage(snapshot.plan, { snapshotState: snapshot.snapshotState });
  await downloadAndRecord("package", `${currentPlan.caseVersionId}-${snapshot.filenameToken}-paket.json`, JSON.stringify(packageData, null, 2), "application/json", snapshot);
  statusMessage = `${snapshot.snapshotState === "draft" ? "Als Entwurf gekennzeichnetes" : "Versioniertes"} Kundenpaket erstellt und protokolliert`;
  setText("status", statusMessage);
}

async function exportCashflowCsv() {
  const snapshot = await prepareExportSnapshot();
  const lines = ["Monat;Einnahmen;Private Ausgaben;Versicherungen automatisch;Sparen;Cashflow"];
  snapshot.result.cashflow.monthly.forEach((entry) => lines.push([entry.month, entry.grossIncome, entry.manualPrivateExpense, entry.insuranceExpense, entry.savings, entry.cashflow].join(";")));
  await downloadAndRecord("cashflow-csv", `${currentPlan.caseVersionId}-${snapshot.filenameToken}-cashflow.csv`, `\uFEFF${lines.join("\n")}`, "text/csv;charset=utf-8", snapshot);
  statusMessage = "Cashflow-CSV erstellt und protokolliert";
  setText("status", statusMessage);
}

function forecastCsvLines(forecast) {
  const capitalLabel = forecast.withdrawalMode === "desired-budget" ? "Kapital nach Wunschentnahme" : "Kapital nach Entnahme";
  const lines = [`Monat;Phase;Vermögen;Verbindlichkeiten;Nettovermögen ohne Entnahme;Cashflow;${capitalLabel};Maximal tragfähige Entnahme;Wunschbudget;Benötigte Entnahme;Tatsächlich verfügbar;Ziellücke;Erforderlicher Zielpfad;Flags`];
  const projectionRows = forecast.phaseMonthly || forecast.monthly || [];
  projectionRows.forEach((entry) => lines.push([
    `${MONTH_NAMES[Math.max(0, Number(entry.calendarMonth || 1) - 1)]} ${entry.calendarYear}`,
    phaseLabel(entry.phase),
    entry.totalAssets,
    entry.liabilities,
    entry.netWorth,
    entry.cashflow,
    forecastCapitalAfterWithdrawal(entry, forecast),
    entry.monthlyWithdrawal,
    entry.desiredMonthlyBudget,
    entry.desiredWithdrawal,
    entry.goalAvailableIncome,
    entry.goalBudgetGap,
    entry.requiredGoalCapital,
    (entry.flags || []).join(",")
  ].join(";")));
  return lines;
}

async function exportForecastCsv() {
  const snapshot = await prepareExportSnapshot();
  const lines = forecastCsvLines(snapshot.result.forecast);
  await downloadAndRecord("forecast-csv", `${currentPlan.caseVersionId}-${snapshot.filenameToken}-forecast.csv`, `\uFEFF${lines.join("\n")}`, "text/csv;charset=utf-8", snapshot);
  statusMessage = "Forecast-CSV erstellt und protokolliert";
  setText("status", statusMessage);
}
function xmlEscape(value) { return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;"); }
function excelColumnName(index) { let number = index + 1; let name = ""; while (number > 0) { const remainder = (number - 1) % 26; name = String.fromCharCode(65 + remainder) + name; number = Math.floor((number - 1) / 26); } return name; }
function excelFormula(formula, cachedValue) { return { formula, value: cachedValue }; }
function xlsxWorksheetXml(rows) { const maximumColumn = Math.max(...rows.map((row) => row.length), 1); const maximumRow = Math.max(rows.length, 1); const rowXml = rows.map((row, rowIndex) => `<row r="${rowIndex + 1}">${row.map((cellValue, columnIndex) => { const cellReference = `${excelColumnName(columnIndex)}${rowIndex + 1}`; if (cellValue && typeof cellValue === "object" && Object.prototype.hasOwnProperty.call(cellValue, "formula")) { const cachedValue = Number(cellValue.value || 0); return `<c r="${cellReference}"><f>${xmlEscape(cellValue.formula)}</f><v>${Number.isFinite(cachedValue) ? cachedValue : 0}</v></c>`; } if (typeof cellValue === "number" && Number.isFinite(cellValue)) return `<c r="${cellReference}"><v>${cellValue}</v></c>`; return `<c r="${cellReference}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(cellValue)}</t></is></c>`; }).join("")}</row>`).join(""); return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${excelColumnName(maximumColumn - 1)}${maximumRow}"/><sheetData>${rowXml}</sheetData></worksheet>`; }
function xlsxWorkbookXml(sheetNames) { return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetNames.map((name, index) => `<sheet name="${xmlEscape(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets><calcPr calcId="171027"/></workbook>`; }
function xlsxContentTypes(sheetCount) { return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${Array.from({ length: sheetCount }, (_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`; }
function xlsxWorkbookRelationships(sheetCount) { return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${Array.from({ length: sheetCount }, (_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}</Relationships>`; }
function uint32(value) { const bytes = new Uint8Array(4); new DataView(bytes.buffer).setUint32(0, value >>> 0, true); return bytes; }
function uint16(value) { const bytes = new Uint8Array(2); new DataView(bytes.buffer).setUint16(0, value, true); return bytes; }
function concatBytes(parts) { const totalLength = parts.reduce((total, part) => total + part.length, 0); const result = new Uint8Array(totalLength); let offset = 0; parts.forEach((part) => { result.set(part, offset); offset += part.length; }); return result; }
function crc32(bytes) { let crc = 0xffffffff; for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); } return (crc ^ 0xffffffff) >>> 0; }
function zipStore(entries) { const encoder = new TextEncoder(); const localParts = []; const centralParts = []; let offset = 0; entries.forEach((entry) => { const nameBytes = encoder.encode(entry.name); const dataBytes = typeof entry.content === "string" ? encoder.encode(entry.content) : entry.content; const checksum = crc32(dataBytes); const localHeader = concatBytes([uint32(0x04034b50), uint16(20), uint16(0x800), uint16(0), uint16(0), uint16(0), uint32(checksum), uint32(dataBytes.length), uint32(dataBytes.length), uint16(nameBytes.length), uint16(0)]); localParts.push(localHeader, nameBytes, dataBytes); const centralHeader = concatBytes([uint32(0x02014b50), uint16(20), uint16(20), uint16(0x800), uint16(0), uint16(0), uint16(0), uint32(checksum), uint32(dataBytes.length), uint32(dataBytes.length), uint16(nameBytes.length), uint16(0), uint16(0), uint16(0), uint16(0), uint32(0), uint32(offset)]); centralParts.push(centralHeader, nameBytes); offset += localHeader.length + nameBytes.length + dataBytes.length; }); const centralDirectory = concatBytes(centralParts); const localDirectory = concatBytes(localParts); const endRecord = concatBytes([uint32(0x06054b50), uint16(0), uint16(0), uint16(entries.length), uint16(entries.length), uint32(centralDirectory.length), uint32(localDirectory.length), uint16(0)]); return concatBytes([localDirectory, centralDirectory, endRecord]); }
function addExcelTotalRow(rows, label, startRow, endRow, numericColumns, cachedValues) { const totalRow = [label]; for (let columnIndex = 1; columnIndex < Math.max(...numericColumns) + 1; columnIndex += 1) { const columnName = excelColumnName(columnIndex); const cachedValue = cachedValues[columnIndex] || 0; totalRow.push(numericColumns.includes(columnIndex) ? excelFormula(`SUM(${columnName}${startRow}:${columnName}${endRow})`, cachedValue) : ""); } rows.push(totalRow); }
function buildExcelSheets() {
  const monthlyHeaders = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
  const monthlyValue = (kind, monthIndex) => currentPlan.incomeExpense.lines.filter((line) => line.kind === kind).reduce((total, line) => total + Number(line.monthly?.[monthIndex] || 0) * Number(line.share == null ? 1 : line.share), 0);
  const monthlyValues = (kind) => monthlyHeaders.map((_, monthIndex) => roundMoney(monthlyValue(kind, monthIndex)));
  const annualValue = (values) => roundMoney(values.reduce((total, value) => total + Number(value || 0), 0));
  const ensureRecords = (records, emptyLabel) => records.length ? records : [{ label: emptyLabel, currentValue: 0, monthlyCashflow: 0, id: "" }];
  const liquidityAssets = ensureRecords(currentPlan.assets.filter((asset) => asset.type === "liquidity"), "Keine Liquiditätsposition");
  const liquidityRows = [["Gesellschaft", "IBAN", "Details", "Produkt", "Beginn", "Ablauf", "Zins/Gewinn", "Guthaben", "Mtl.", "__row_id"]];
  liquidityAssets.forEach((asset) => liquidityRows.push([asset.label, "", "", "", asset.startDate || "", asset.endDate || "", Number(asset.annualYield || 0) * 100, Number(asset.currentValue || 0), Number(asset.monthlyCashflow || 0), asset.id || ""]));
  addExcelTotalRow(liquidityRows, "Summe", 2, liquidityRows.length, [7, 8], { 7: liquidityAssets.reduce((total, asset) => total + Number(asset.currentValue || 0), 0), 8: liquidityAssets.reduce((total, asset) => total + Number(asset.monthlyCashflow || 0), 0) });

  const propertyAssets = ensureRecords(currentPlan.assets.filter((asset) => asset.type === "property"), "Keine Immobilie");
  const propertyRows = [["Objekt", "Darlehen", "Darlehensstand", "Kaufpreis", "Akt. Wert Immobilie", "Eigenkapital", "Mtl. Cashflow", "Nebenkosten", "Hausgeld", "Eigenanteil", "Verkaufserlös", "Darlehen mtl.", "__row_id"]];
  const propertyResultsById = new Map(currentResult.properties.properties.map((asset) => [asset.id, asset]));
  const propertyExportRows = propertyAssets.map((asset) => {
    const calculated = propertyResultsById.get(asset.id) || asset;
    const linkedLoans = currentPlan.liabilities.filter((loan) => loan.propertyId === asset.id);
    const originalLoanAmount = linkedLoans.reduce((total, loan) => total + Number(loan.originalAmount || loan.remainingBalance || 0), 0);
    return [asset.label, originalLoanAmount, Number(calculated.loanBalance || 0), Number(asset.purchasePrice || 0), Number(asset.currentValue || 0), Number(calculated.equity ?? asset.currentValue ?? 0), Number(calculated.effectiveCashflow ?? asset.monthlyCashflow ?? 0), Number(asset.operatingCosts || 0), Number(asset.houseMoney || 0), Number(asset.equityShare || 0), Number(calculated.netSaleProceeds || 0), Number(calculated.debtService || 0), asset.id || ""];
  });
  propertyExportRows.forEach((row) => propertyRows.push(row));
  const propertyNumericColumns = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  addExcelTotalRow(propertyRows, "Summe", 2, propertyRows.length, propertyNumericColumns, Object.fromEntries(propertyNumericColumns.map((columnIndex) => [columnIndex, propertyExportRows.reduce((total, row) => total + Number(row[columnIndex] || 0), 0)])));

  const pensionAssets = ensureRecords(currentPlan.assets.filter((asset) => asset.type === "pension"), "Keine Rente");
  const pensionRows = [["Gesellschaft / Produkt", "Nr.", "Details", "Todesfallsumme", "BU-Rente", "Rentenzahlung", "Abl. Summe", "Guthaben", "Vertragsart", "Anlagetyp", "Beginn", "Ablauf", "Beitrag mtl.", "__row_id"]];
  pensionAssets.forEach((asset) => pensionRows.push([asset.label, "", "", 0, 0, Number(asset.monthlyCashflow || 0), 0, Number(asset.currentValue || 0), "Private Rente", asset.type, asset.startDate || "", asset.endDate || "", 0, asset.id || ""]));
  addExcelTotalRow(pensionRows, "Summe", 2, pensionRows.length, [3, 4, 5, 6, 7, 12], { 3: 0, 4: 0, 5: pensionAssets.reduce((total, asset) => total + Number(asset.monthlyCashflow || 0), 0), 6: 0, 7: pensionAssets.reduce((total, asset) => total + Number(asset.currentValue || 0), 0), 12: 0 });

  const riskRows = [["Gesellschaft", "Nr.", "Todesfallsumme", "Produkt", "Beginn", "Ablauf", "BU-Leistung", "Details", "Beitrag mtl.", "__row_id"]];
  const riskContracts = ensureRecords(currentPlan.riskContracts.map((contract) => ({ ...contract })), "Keine Risikoposition");
  riskContracts.forEach((contract) => riskRows.push([contract.provider || contract.label, contract.policyNumber || "", Number(contract.insuredSum || 0), contract.type === "disability" ? "Berufsunfähigkeit" : "Todesfall", contract.startDate || "", contract.endDate || "", Number(contract.monthlyBenefit || 0), contract.label || "", Number(contract.monthlyPremium || 0), contract.id || ""]));
  addExcelTotalRow(riskRows, "Summe", 2, riskRows.length, [2, 6, 8], { 2: riskContracts.reduce((total, contract) => total + Number(contract.insuredSum || 0), 0), 6: riskContracts.reduce((total, contract) => total + Number(contract.monthlyBenefit || 0), 0), 8: riskContracts.reduce((total, contract) => total + Number(contract.monthlyPremium || 0), 0) });

  const loanRows = [["Bank", "Darlehen", "Darlehensstand", "Darlehen nr.", "Zins", "Tilgung", "Beginn", "Ablauf", "Details", "Mtl. Rate", "__row_id"]];
  const loans = ensureRecords(currentPlan.liabilities.map((loan) => ({ ...loan, label: loan.bank || loan.label })), "Keine Kreditposition");
  const loanSchedulesById = new Map(currentResult.loanSchedules.map((schedule) => [schedule.loanId, schedule]));
  const loanExportRows = loans.map((loan) => [loan.label, Number(loan.originalAmount || loan.remainingBalance || 0), Number(loan.remainingBalance || 0), loan.loanNumber || "", Number(loan.interestRate || 0) * 100, Number(loan.repaymentRate || 0) * 100, loan.startDate || "", loan.endDate || "", loan.details || "", Number(loanSchedulesById.get(loan.id)?.schedule[0]?.payment || 0), loan.id || ""]);
  loanExportRows.forEach((row) => loanRows.push(row));
  addExcelTotalRow(loanRows, "Summe", 2, loanRows.length, [1, 2, 9], { 1: loanExportRows.reduce((total, row) => total + Number(row[1] || 0), 0), 2: loanExportRows.reduce((total, row) => total + Number(row[2] || 0), 0), 9: loanExportRows.reduce((total, row) => total + Number(row[9] || 0), 0) });

  const incomeRows = [["Position", ...monthlyHeaders, "Jahr", "__row_id"]];
  const linesByKind = new Map();
  currentPlan.incomeExpense.lines.forEach((line) => { if (!linesByKind.has(line.kind)) linesByKind.set(line.kind, []); linesByKind.get(line.kind).push(line); });
  for (const [kind, lines] of linesByKind) {
    const firstDataRow = incomeRows.length + 1;
    lines.forEach((line) => { const values = line.monthly.map((value) => roundMoney(Number(value || 0) * Number(line.share == null ? 1 : line.share))); const rowNumber = incomeRows.length + 1; incomeRows.push([line.label, ...values, excelFormula(`SUM(B${rowNumber}:M${rowNumber})`, annualValue(values)), line.id || ""]); });
    const lastDataRow = incomeRows.length;
    const subtotalValues = monthlyHeaders.map((_, monthIndex) => roundMoney(lines.reduce((total, line) => total + roundMoney(Number(line.monthly?.[monthIndex] || 0) * Number(line.share == null ? 1 : line.share)), 0)));
    const subtotalRow = incomeRows.length + 1;
    incomeRows.push([`${typeLabels[kind] || kind} · Summe`, ...subtotalValues.map((value, monthIndex) => excelFormula(`SUM(${excelColumnName(monthIndex + 1)}${firstDataRow}:${excelColumnName(monthIndex + 1)}${lastDataRow})`, value)), excelFormula(`SUM(B${subtotalRow}:M${subtotalRow})`, annualValue(subtotalValues)), `group:${kind}`]);
  }
  const automaticInsuranceValues = currentResult.cashflow.monthly.map((entry) => Number(entry.insuranceExpense || 0));
  const automaticInsuranceRow = incomeRows.length + 1;
  incomeRows.push(["Versicherungen · automatisch aus Absicherung", ...automaticInsuranceValues, excelFormula(`SUM(B${automaticInsuranceRow}:M${automaticInsuranceRow})`, annualValue(automaticInsuranceValues)), "derived:insurance-premiums"]);

  const cashflowRows = currentResult.cashflow.monthly;
  const summaryRows = [["Position", ...monthlyHeaders, "Jahr", "__row_id"]];
  const appendSummaryInput = (label, key, rowId, sign = 1) => { const values = cashflowRows.map((entry) => roundMoney(Number(entry[key] || 0) * sign)); const rowNumber = summaryRows.length + 1; summaryRows.push([label, ...values, excelFormula(`SUM(B${rowNumber}:M${rowNumber})`, annualValue(values)), rowId]); };
  appendSummaryInput("Einnahmen Aktiv", "activeIncome", "active-income");
  appendSummaryInput("Einnahmen Passiv", "passiveIncome", "passive-income");
  appendSummaryInput("Renten", "pensionIncome", "pension-income");
  const grossRow = summaryRows.length + 1;
  summaryRows.push(["Brutto", ...cashflowRows.map((entry, monthIndex) => { const column = excelColumnName(monthIndex + 1); return excelFormula(`SUM(${column}2:${column}4)`, entry.grossIncome); }), excelFormula(`SUM(B${grossRow}:M${grossRow})`, currentResult.cashflow.annual.grossIncome), "summary:gross"]);
  appendSummaryInput("Abschreibung", "depreciation", "depreciation");
  appendSummaryInput("Steuer Rücklage", "taxReserve", "tax-reserve");
  const netRow = summaryRows.length + 1;
  summaryRows.push(["Netto", ...cashflowRows.map((entry, monthIndex) => { const column = excelColumnName(monthIndex + 1); return excelFormula(`SUM(${column}${grossRow})-SUM(${column}${netRow - 1})`, entry.netIncome); }), excelFormula(`SUM(B${netRow}:M${netRow})`, currentResult.cashflow.annual.netIncome), "summary:net"]);
  appendSummaryInput("Ausgaben Privat", "manualPrivateExpense", "private-expense");
  appendSummaryInput("Versicherungen automatisch", "insuranceExpense", "insurance-expense");
  appendSummaryInput("Sparen", "savings", "savings");
  appendSummaryInput("Ausgaben Objekt", "objectExpense", "object-expense");
  appendSummaryInput("Ausgaben Geschäftlich", "businessExpense", "business-expense");
  const cashflowRow = summaryRows.length + 1;
  summaryRows.push(["Cash Flow", ...cashflowRows.map((entry, monthIndex) => { const column = excelColumnName(monthIndex + 1); return excelFormula(`SUM(${column}${netRow})-SUM(${column}${cashflowRow - 5}:${column}${cashflowRow - 1})`, entry.cashflow); }), excelFormula(`SUM(B${cashflowRow}:M${cashflowRow})`, currentResult.cashflow.annual.cashflow), "summary:cashflow"]);

  const future = currentResult.forecast;
  const futureCapitalLabel = future.withdrawalMode === "desired-budget" ? "Kapital nach Wunschentnahme" : "Kapital nach Entnahme";
  const futureRows = [
    ["Zukunftsplanung", "Wert", "Erläuterung"],
    ["Planungsmodus", future.withdrawalMode === "desired-budget" ? "Wunschbudget" : "Maximale Entnahme", "Steuert die Zielprüfung"],
    ["Wunschbudget monatlich", future.desiredMonthlyBudget, "Gesamtbudget einschließlich unabhängiger Einnahmen"],
    ["Unabhängige Einnahmen bei Freiheit", future.independentIncomeAtFreedom, "Rente, passive Einnahmen und Objekt-Cashflow"],
    ["Benötigte Entnahme monatlich", future.desiredWithdrawalAtFreedom, "Wunschbudget abzüglich unabhängiger Einnahmen"],
    ["Maximal tragfähige Entnahme", future.affordableMonthlyWithdrawal, `${future.withdrawalYears} Jahre`],
    ["Konstante Basisentnahme mit Einnahmen", future.sustainableMonthlyBudget, "Gleichbleibende Entnahmebasis ohne spätere Einkommensstufen"],
    [future.goalUsesFutureIncome ? "Startdifferenz zur konstanten Basis" : "Monatliche Ziellücke", future.incomeGapAtFreedom, future.goalUsesFutureIncome ? "Keine Versorgungslücke; spätere Einnahmen sind im Zielpfad berücksichtigt" : "Wunschbudget abzüglich nachhaltig finanzierbarem Budget"],
    ["Spätere Einnahmen im Zielpfad", future.goalUsesFutureIncome ? "Ja" : "Nein", "Renten und passive Einnahmen werden monatsgenau berücksichtigt"],
    ["Kapital bei Freiheit nach Reserve", future.goalCapitalAtFreedom, "Für die Wunschentnahme verfügbar"],
    ["Erforderliches Zielkapital", future.requiredCapitalForGoal, "Barwert der Wunschentnahmen"],
    ["Zusätzliches Zielkapital", future.capitalGapForGoal, "Lücke zum Freiheitsbeginn"],
    ["Einmallösung heute", future.solution?.additionalOneTimeNeededNow || 0, "Zusätzlich anzulegen"],
    ["Monatslösung", future.solution?.additionalMonthlyNeeded || 0, "Zusätzlich bis zum Freiheitsbeginn anzulegen"],
    [],
    ["Monat", "Wunschbudget", "Unabhängige Einnahmen", "Benötigte Entnahme", "Tatsächlich verfügbar", "Ziellücke", futureCapitalLabel, "Erforderlicher Zielpfad", "Fresh Money mtl."]
  ];
  const futureProjectionRows = future.phaseMonthly || future.monthly;
  futureProjectionRows.forEach((entry) => futureRows.push([`${MONTH_NAMES[Math.max(0, Number(entry.calendarMonth || 1) - 1)]} ${entry.calendarYear}`, Number(entry.desiredMonthlyBudget || 0), Number(entry.independentMonthlyIncome || 0), Number(entry.desiredWithdrawal || 0), Number(entry.goalAvailableIncome || 0), Number(entry.goalBudgetGap || 0), forecastCapitalAfterWithdrawal(entry, future), Number(entry.requiredGoalCapital || 0), Number(entry.freshMoney || 0)]));

  return [["Liquidität", liquidityRows], ["Immobilien", propertyRows], ["Renten", pensionRows], ["Risikoverträge", riskRows], ["Kredite", loanRows], ["Einnahmen & Ausgaben", incomeRows], ["Zusammenfassung", summaryRows], ["Zukunftsplanung", futureRows]];
}
function createXlsxBytes() { const sheets = buildExcelSheets(); const entries = [{ name: "[Content_Types].xml", content: xlsxContentTypes(sheets.length) }, { name: "_rels/.rels", content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` }, { name: "xl/workbook.xml", content: xlsxWorkbookXml(sheets.map(([name]) => name)) }, { name: "xl/_rels/workbook.xml.rels", content: xlsxWorkbookRelationships(sheets.length) }]; sheets.forEach(([, rows], index) => entries.push({ name: `xl/worksheets/sheet${index + 1}.xml`, content: xlsxWorksheetXml(rows) })); return zipStore(entries); }
async function exportExcel() {
  const snapshot = await prepareExportSnapshot();
  await downloadAndRecord("xlsx", `${currentPlan.caseVersionId}-${snapshot.filenameToken}-gesamt.xlsx`, createXlsxBytes(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", snapshot);
  statusMessage = "Excel-Arbeitsmappe erstellt und protokolliert";
  setText("status", statusMessage);
  setText("export-file-status", "Excel erstellt");
}

function renderPrintReport(snapshotHash) {
  document.getElementById("generated-print-report")?.remove();
  const report = document.createElement("article");
  report.id = "generated-print-report";
  report.className = "print-report";
  const isDraft = serializeComparablePlan(currentPlan) !== lastPersistedPlan;
  const statusLabels = { achieved: "Ziel im vollständigen Rechenhorizont erreicht", depleted: "Kapital reicht nicht über die gesamte Entnahmephase", gap: "Zieldeckung am Freiheitsbeginn noch nicht erreicht" };
  const cashflowRows = [
    ["Einnahmen gesamt", currentResult.cashflow.annual.grossIncome],
    ["Steuerrücklage (Planungsnäherung)", -currentResult.cashflow.annual.taxReserve],
    ["Private Ausgaben einschließlich Versicherungen", -currentResult.cashflow.annual.privateExpense],
    ["Sparen", -currentResult.cashflow.annual.savings],
    ["Objekt- und Geschäftsausgaben", -(currentResult.cashflow.annual.objectExpense + currentResult.cashflow.annual.businessExpense)],
    ["Jahres-Cashflow", currentResult.cashflow.annual.cashflow]
  ];
  const forecast = currentResult.forecast;
  const solution = forecast.solution || {};
  const monthlySolution = solution.additionalMonthlyNeeded == null ? "Nicht berechenbar" : formatEuro(solution.additionalMonthlyNeeded, true);
  report.innerHTML = `<header class="print-report-header"><div><p class="eyebrow">3D - Finanzplaner · Kundenbericht</p><h1>${escapeHtml(currentPlan.customer.displayName || "Fiktiver Testfall")}</h1><p>${escapeHtml(currentPlan.customer.caseLabel || currentPlan.caseVersionId)}</p></div><div><strong>${isDraft ? "Ungesicherter Ergebnissnapshot" : `Gespeicherte Version ${currentPlan.versionNumber}`}</strong><small>${escapeHtml(new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short" }).format(new Date()))}</small><small>SHA-256 ${escapeHtml(String(snapshotHash || "").slice(0, 16))}…</small></div></header><section class="print-report-grid"><div class="print-report-card"><span>Bruttovermögen</span><strong>${formatEuro(currentResult.balance.grossAssets)}</strong><small>Bewertungsstand der Akte</small></div><div class="print-report-card"><span>Verbindlichkeiten</span><strong>${formatEuro(currentResult.balance.liabilities)}</strong><small>Restschulden</small></div><div class="print-report-card"><span>Nettovermögen</span><strong>${formatEuro(currentResult.balance.netWorth)}</strong><small>Vermögen abzüglich Schulden</small></div><div class="print-report-card"><span>Monatlicher Cashflow</span><strong>${formatEuro(currentResult.cashflow.averageCashflow, true)}</strong><small>Durchschnitt des Planjahres</small></div><div class="print-report-card"><span>Kapital nach Reserve</span><strong>${formatEuro(forecast.goalCapitalAtFreedom)}</strong><small>am Beginn der finanziellen Freiheit</small></div><div class="print-report-card"><span>Wunschbudget</span><strong>${formatEuro(forecast.desiredMonthlyBudget, true)}</strong><small>Gesamtbudget pro Monat</small></div></section><section class="print-report-section"><h2>Haushalts-Cashflow</h2><table><thead><tr><th>Position</th><th>Jahr</th><th>Monat Ø</th></tr></thead><tbody>${cashflowRows.map(([label, value]) => `<tr><td>${escapeHtml(label)}</td><td>${formatEuro(value, true)}</td><td>${formatEuro(value / 12, true)}</td></tr>`).join("")}</tbody></table></section><section class="print-report-section"><h2>Zukunftsplanung</h2><div class="print-report-grid"><div class="print-report-card"><span>Status</span><strong>${escapeHtml(statusLabels[forecast.goalStatus] || "Planungsstatus offen")}</strong><small>Simulation bis Monat ${forecast.phaseMonths}</small></div><div class="print-report-card"><span>Nachhaltig finanzierbar</span><strong>${formatEuro(forecast.sustainableMonthlyBudget, true)}</strong><small>Ziellücke ${formatEuro(forecast.incomeGapAtFreedom, true)}</small></div><div class="print-report-card"><span>Zielkapital</span><strong>${formatEuro(forecast.requiredCapitalForGoal)}</strong><small>Deckung ${formatPercent(forecast.goalCoverage)}</small></div><div class="print-report-card"><span>Zusätzlich einmalig</span><strong>${formatEuro(solution.additionalOneTimeNeededNow || 0)}</strong><small>heute anzulegen</small></div><div class="print-report-card"><span>Zusätzlich monatlich</span><strong>${monthlySolution}</strong><small>bis zum Freiheitsbeginn</small></div><div class="print-report-card"><span>Noch frei im Haushalt</span><strong>${formatEuro(solution.freeMonthlyCashflow || 0, true)}</strong><small>für einen möglichen Lückenschluss</small></div></div></section><section class="print-report-section"><h2>Absicherung</h2><table><tbody><tr><td>Todesfallabsicherung</td><td>${formatEuro(currentResult.risk.deathCoverage)}</td><td>Bedarfslücke ${formatEuro(currentResult.risk.deathGap)}</td></tr><tr><td>Berufsunfähigkeitsleistung</td><td>${formatEuro(currentResult.risk.disabilityCoverage)}</td><td>Bedarfslücke ${formatEuro(currentResult.risk.disabilityGap)}</td></tr><tr><td>Versicherungsbeiträge im Planjahr</td><td>${formatEuro(currentResult.risk.annualPremiums)}</td><td>${currentResult.risk.activeContractCount} am Stichtag aktive Verträge</td></tr></tbody></table></section><p class="print-report-disclaimer"><strong>Planungshinweis:</strong> Dieser Bericht enthält ausschließlich die aktuell geöffnete Akte und bewusst freigegebene Ergebnisfelder. Steuerreserve, Renditen und Projektionen sind Planungsannahmen, keine Steuer-, Rechts- oder Produktberatung. Die Entwicklungsfassung ist weiterhin ausschließlich für fiktive Daten vorgesehen.</p>`;
  document.body.appendChild(report);
  return report;
}

async function printReport() {
  const snapshot = await prepareExportSnapshot();
  renderAll();
  const report = renderPrintReport(snapshot.snapshotHash);
  await dataStore.addAuditEvent(currentPlan.caseVersionId, "report.printed", "Druckansicht/PDF aufgerufen", { versionNumber: currentPlan.versionNumber, snapshotHash: snapshot.snapshotHash, snapshotState: snapshot.snapshotState });
  auditRecords = await dataStore.listAuditEvents(currentPlan.caseVersionId);
  statusMessage = "Druckansicht bereit";
  setText("status", statusMessage);
  window.addEventListener("afterprint", () => report.remove(), { once: true });
  window.print();
}

function addIncomeLine() {
  const labelInput = document.getElementById("new-line-label");
  const label = labelInput.value.trim();
  if (!label) return;
  rememberHistory();
  const kind = document.getElementById("new-line-kind").value;
  const amount = parseNumber(document.getElementById("new-line-amount").value);
  const savingsHorizon = kind === "savings" ? "medium" : null;
  currentPlan.incomeExpense.lines.push({ id: `line-${Date.now()}-${Math.random().toString(16).slice(2)}`, label, kind, section: kind === "savings" ? savingsSectionForHorizon(savingsHorizon) : typeLabels[kind] || "Sonstiges", group: defaultGroupForKind(kind), householdTemplateId: null, savingsHorizon, frequency: "monthly", startMonth: 0, endMonth: 11, share: 1, comment: document.getElementById("new-line-comment").value, monthly: Array(12).fill(amount), actualMode: "linked", actualMonthly: Array(12).fill(amount) });
  labelInput.value = "";
  document.getElementById("new-line-comment").value = "";
  document.getElementById("new-line-amount").value = "0";
  statusMessage = "Eigene Position hinzugefügt";
  renderAll();
}
function addAsset() { const label = document.getElementById("new-asset-label").value.trim(); if (!label) return; rememberHistory(); currentPlan.assets.push({ id: `asset-${Date.now()}`, type: document.getElementById("new-asset-type").value, label, currentValue: parseNumber(document.getElementById("new-asset-value").value), purchasePrice: 0, monthlyContribution: null, monthlyCashflow: parseNumber(document.getElementById("new-asset-cashflow").value), cashflowMode: "manual", annualYield: 0, useIndividualYield: false, startDate: "", endDate: "", isForecastRelevant: true }); document.getElementById("new-asset-label").value = ""; statusMessage = "Neuer Vermögenswert hinzugefügt"; renderAll(); }
function addLoan() { const label = document.getElementById("new-loan-label").value.trim(); if (!label) return; rememberHistory(); const remainingBalance = parseNumber(document.getElementById("new-loan-balance").value); currentPlan.liabilities.push({ id: `loan-${Date.now()}`, type: "loan", label, bank: "TEST Bank", originalAmount: remainingBalance, remainingBalance, interestRate: parseNumber(document.getElementById("new-loan-interest").value) / 100, repaymentRate: parseNumber(document.getElementById("new-loan-repayment").value) / 100, repaymentMode: "declining-rate", monthlyPayment: 0, repaymentFreeMonths: 0, termMonths: 0, extraRepayments: [] }); document.getElementById("new-loan-label").value = ""; statusMessage = "Neuer Kredit hinzugefügt"; renderAll(); }
function addRisk() { const label = document.getElementById("new-risk-label").value.trim(); if (!label) return; rememberHistory(); currentPlan.riskContracts.push({ id: `risk-${Date.now()}`, label, type: document.getElementById("new-risk-type").value, provider: "TEST Gesellschaft", policyNumber: "", insuredSum: parseNumber(document.getElementById("new-risk-sum").value), monthlyBenefit: parseNumber(document.getElementById("new-risk-benefit").value), monthlyPremium: 0, startDate: "", endDate: "", annualIncrease: 0, notes: "" }); document.getElementById("new-risk-label").value = ""; statusMessage = "Neuer Risikovertrag hinzugefügt"; renderAll(); }
function addTracking() { rememberHistory(); const date = document.getElementById("new-tracking-date").value || new Date().toISOString().slice(0, 10); const netWorth = parseNumber(document.getElementById("new-tracking-net-worth").value); currentPlan.trackingSnapshots.push({ id: `snapshot-${Date.now()}`, date, total: currentResult.balance.grossAssets, netWorth: netWorth || currentResult.balance.netWorth, byType: clone(currentResult.balance.byType), debt: currentResult.balance.liabilities, note: document.getElementById("new-tracking-note").value }); currentPlan.trackingSnapshots.sort((first, second) => first.date.localeCompare(second.date)); statusMessage = "Tracking-Snapshot mit Einzelwerten hinzugefügt"; renderAll(); }
function addNote() { const text = document.getElementById("new-note-text").value.trim(); if (!text) return; rememberHistory(); currentPlan.notes.push({ id: `note-${Date.now()}`, createdAt: document.getElementById("new-note-date").value || new Date().toISOString().slice(0, 10), text, priority: document.getElementById("new-note-priority").value }); document.getElementById("new-note-text").value = ""; statusMessage = "Notiz hinzugefügt"; renderAll(); }

function handleInput(event) {
  const target = event.target;
  if (["household-quick-frequency", "household-quick-start", "household-quick-end"].includes(target.id)) { updateHouseholdQuickSchedule(); return; }
  if (["income-schedule-frequency", "income-schedule-start", "income-schedule-end"].includes(target.id)) { updateIncomeScheduleModal(); return; }
  if (target.matches("[data-fresh-money]")) { updateFreshMoneyTotals(); return; }
  if (target.id === "customer-search" || target.id === "global-customer-search") {
    if (target.id === "global-customer-search" && document.getElementById("customer-search")) document.getElementById("customer-search").value = target.value;
    if (target.id === "customer-search" && document.getElementById("global-customer-search")) document.getElementById("global-customer-search").value = target.value;
    customerDirectoryFilter = "all";
    activateTab("customers");
    renderCustomers();
    return;
  }
  const phaseControlPrefix = target.dataset.phaseYearSelect || target.dataset.phaseMonthSelect;
  if (phaseControlPrefix) {
    const ids = phaseControlIds(phaseControlPrefix);
    const phaseRows = currentResult.forecast.phaseMonthly || currentResult.forecast.monthly;
    if (target.dataset.phaseYearSelect) {
      const targetYear = parseNumber(target.value);
      const currentRow = phaseRows[Number(currentPlan.forecastSettings.phaseMonth || 0)] || phaseRows[0];
      const matchingRow = phaseRows.find((row) => Number(row.calendarYear) === targetYear && Number(row.calendarMonth) === Number(currentRow?.calendarMonth)) || phaseRows.find((row) => Number(row.calendarYear) === targetYear);
      currentPlan.forecastSettings.phaseMonth = Number(matchingRow?.monthIndex || 0);
    } else currentPlan.forecastSettings.phaseMonth = Math.min(Math.max(0, parseNumber(document.getElementById(ids.month)?.value)), Math.max(phaseRows.length - 1, 0));
    renderPhasePair("simulation");
    renderPhasePair("forecast");
    return;
  }
  if (autoRecalculationInputs.has(target.id) || target.matches("[data-return-type]")) {
    clearTimeout(autoRecalculationTimer);
    autoRecalculationTimer = setTimeout(() => { rememberHistory(); applyInputs(); statusMessage = "Annahme übernommen und neu berechnet"; renderAll(); }, 220);
    return;
  }
  if (["phase-include-properties-secondary", "forecast-phase-include-properties"].includes(target.id)) { rememberHistory(); document.getElementById("forecast-include-properties").checked = target.checked; currentPlan.forecastSettings.includeProperties = target.checked; renderAll(); return; }
  if (target.id === "fid-month") { rememberHistory(); setFreedomTarget(currentPlan.forecastSettings.forecastYear || new Date().getFullYear(), parseNumber(target.value)); currentResult = calculatePlan(currentPlan); renderAll(); return; }
  if (target.id === "forecast-ignore-rent-expiry-secondary") { rememberHistory(); document.getElementById("forecast-ignore-rent-expiry").checked = target.checked; currentPlan.forecastSettings.ignoreRentExpiry = target.checked; renderAll(); return; }
  if (target.id === "forecast-show-detail-flags") { renderSimulation(); return; }
  const customerFieldIds = ["customer-display-name", "customer-first-name", "customer-last-name", "customer-email", "customer-birth-date", "customer-case-label"];
  const changesPlan = target.dataset.incomeId || target.dataset.assetId || target.dataset.loanId || target.dataset.riskId || target.dataset.trackingId || target.dataset.noteId || target.dataset.partnerField || customerFieldIds.includes(target.id);
  if (changesPlan) rememberHistory();
  if (target.dataset.incomeId) {
    const line = getLine(target.dataset.incomeId);
    if (!line) return;
    if (target.dataset.incomeField === "label") line.label = target.value;
    if (target.dataset.incomeField === "group") line.group = target.value || "Sonstiges";
    if (target.dataset.incomeField === "kind") {
      line.kind = target.value;
      line.savingsHorizon = target.value === "savings" ? "medium" : null;
      line.section = target.value === "savings" ? savingsSectionForHorizon(line.savingsHorizon) : typeLabels[target.value] || "Sonstiges";
      line.group = defaultGroupForKind(target.value);
      line.householdTemplateId = null;
    }
    if (target.dataset.incomeField === "householdTemplateId") Object.assign(line, applyHouseholdTemplate(line, target.value));
    if (target.dataset.incomeField === "savingsHorizon") {
      const defaultTemplateByHorizon = { short: "savings-liquidity", medium: "savings-securities", long: "savings-pension" };
      Object.assign(line, applyHouseholdTemplate(line, defaultTemplateByHorizon[target.value] || defaultTemplateByHorizon.medium));
    }
    if (target.dataset.incomeField === "quickAmount") {
      const schedule = normalizeHouseholdSchedule(line);
      if (schedule.frequency !== "custom") setHouseholdSchedule(line, parseNumber(target.value), schedule.frequency, schedule.startMonth, schedule.endMonth);
    }
    if (target.dataset.incomeField === "quickFrequency" && target.value !== "custom") {
      const schedule = normalizeHouseholdSchedule(line);
      setHouseholdSchedule(line, householdScheduleAmount(line), target.value, schedule.startMonth, schedule.endMonth);
    }
    if (target.dataset.incomeField === "month") {
      const monthIndex = Number(target.dataset.monthIndex);
      if (target.dataset.incomeValueMode === "actual") {
        beginManualHouseholdActual(line);
        line.actualMonthly[monthIndex] = parseNumber(target.value);
      } else {
        line.monthly[monthIndex] = parseNumber(target.value);
        const schedule = inferHouseholdSchedule(line.monthly);
        line.frequency = "custom";
        line.startMonth = schedule.startMonth;
        line.endMonth = schedule.endMonth;
        syncLinkedHouseholdActual(line);
      }
    }
    if (target.dataset.incomeField === "share") line.share = parseNumber(target.value) / 100;
  }
  if (target.dataset.incomeId && target.dataset.incomeField === "comment") { const line = getLine(target.dataset.incomeId); if (line) line.comment = target.value; }
  if (target.dataset.assetId) {
    const asset = getAsset(target.dataset.assetId);
    if (!asset) return;
    if (["label", "type", "cashflowMode", "startDate", "endDate", "lastRentIncrease"].includes(target.dataset.assetField)) asset[target.dataset.assetField] = target.value;
    else if (["isForecastRelevant", "useIndividualYield"].includes(target.dataset.assetField)) asset[target.dataset.assetField] = target.checked;
    else if (target.dataset.assetField === "monthlyContribution") asset.monthlyContribution = target.value === "" ? null : parseNumber(target.value);
    else if (["annualYield", "saleCostsRate"].includes(target.dataset.assetField)) asset[target.dataset.assetField] = parseNumber(target.value) / 100;
    else asset[target.dataset.assetField] = parseNumber(target.value);
  }
  if (target.dataset.loanId) {
    const loan = getLoan(target.dataset.loanId);
    if (!loan) return;
    if (["label", "bank", "loanNumber", "startDate", "endDate", "repaymentMode", "assetType", "propertyId"].includes(target.dataset.loanField)) loan[target.dataset.loanField] = target.value;
    else if (["interestRate", "repaymentRate"].includes(target.dataset.loanField)) loan[target.dataset.loanField] = parseNumber(target.value) / 100;
    else loan[target.dataset.loanField] = parseNumber(target.value);
  }
  if (target.dataset.riskId) {
    const contract = getRisk(target.dataset.riskId);
    if (!contract) return;
    contract[target.dataset.riskField] = ["label", "type", "provider", "policyNumber", "startDate", "endDate", "notes"].includes(target.dataset.riskField) ? target.value : parseNumber(target.value);
  }
  if (target.dataset.trackingId) { const snapshot = getSnapshot(target.dataset.trackingId); if (!snapshot) return; snapshot[target.dataset.trackingField] = ["date", "note"].includes(target.dataset.trackingField) ? target.value : parseNumber(target.value); }
  if (target.dataset.noteId) { const note = getNote(target.dataset.noteId); if (!note) return; note[target.dataset.noteField === "date" ? "createdAt" : target.dataset.noteField] = target.value; }
  if (target.id === "customer-display-name") currentPlan.customer.displayName = target.value;
  if (target.id === "customer-first-name") { currentPlan.customer.firstName = target.value; currentPlan.customer.displayName = `${target.value} ${currentPlan.customer.lastName || ""}`.trim(); }
  if (target.id === "customer-last-name") { currentPlan.customer.lastName = target.value; currentPlan.customer.displayName = `${currentPlan.customer.firstName || ""} ${target.value}`.trim(); }
  if (target.id === "customer-email") currentPlan.customer.email = target.value;
  if (target.id === "customer-birth-date") currentPlan.customer.birthDate = target.value;
  if (target.id === "customer-case-label") currentPlan.customer.caseLabel = target.value;
  if (target.dataset.partnerField && currentPlan.customer.partner) currentPlan.customer.partner[target.dataset.partnerField] = target.value;
  const calculationDataEdit = (target.dataset.incomeField && ["kind", "householdTemplateId", "savingsHorizon", "quickAmount", "quickFrequency", "month", "share"].includes(target.dataset.incomeField))
    || (target.dataset.assetField && ["type", "currentValue", "monthlyContribution", "monthlyCashflow", "annualYield", "useIndividualYield", "isForecastRelevant", "cashflowMode", "monthlyGrossRent", "rent", "operatingCosts", "houseMoney", "managementCosts", "maintenanceReserve", "vacancyReserve", "propertyTaxMonthly", "otherPropertyCosts", "saleValue", "saleCosts", "saleCostsRate"].includes(target.dataset.assetField))
    || (target.dataset.loanField && ["remainingBalance", "interestRate", "repaymentRate", "monthlyPayment", "repaymentMode", "repaymentFreeMonths", "termMonths"].includes(target.dataset.loanField))
    || (target.dataset.riskField && ["type", "insuredSum", "monthlyBenefit", "monthlyPremium", "startDate", "endDate"].includes(target.dataset.riskField))
    || (target.dataset.trackingField && ["netWorth", "total"].includes(target.dataset.trackingField));
  if (calculationDataEdit) {
    clearTimeout(autoRecalculationTimer);
    autoRecalculationTimer = setTimeout(() => { statusMessage = "Eingabe übernommen und neu berechnet"; renderAll(); }, 220);
  }
  if (changesPlan) scheduleDraftSave();
}

function activateTab(tabName) { document.querySelectorAll("[data-tab]").forEach((button) => button.classList.toggle("active", button.dataset.tab === tabName)); document.querySelectorAll("[data-panel]").forEach((panel) => panel.classList.toggle("active", panel.dataset.panel === tabName)); setText("active-module-title", moduleLabels[tabName] || "Finanzplanung"); }

function bindEvents() {
  window.addEventListener("unhandledrejection", (event) => {
    const message = event.reason?.message || String(event.reason || "Unbekannter Fehler");
    statusMessage = `Aktion nicht abgeschlossen: ${message}`;
    setText("status", statusMessage);
    event.preventDefault();
  });
  window.addEventListener("online", () => scheduleOneDriveSync(300));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushPendingDraft().then(() => runOneDriveSync({ silent: true })).catch(() => {});
    } else scheduleOneDriveSync(800);
  });
  document.addEventListener("input", handleInput);
  document.addEventListener("dragstart", (event) => {
    const handle = event.target.closest?.("[data-drag-income]");
    if (!handle) return;
    draggedIncomeId = handle.dataset.dragIncome;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", draggedIncomeId);
    handle.closest("tr")?.classList.add("dragging-row");
  });
  document.addEventListener("dragover", (event) => {
    const row = event.target.closest?.("[data-income-row]");
    if (!row || !draggedIncomeId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    document.querySelectorAll(".drop-target-row").forEach((entry) => entry.classList.remove("drop-target-row"));
    row.classList.add("drop-target-row");
  });
  document.addEventListener("drop", (event) => {
    const targetRow = event.target.closest?.("[data-income-row]");
    if (!targetRow || !draggedIncomeId || targetRow.dataset.incomeRow === draggedIncomeId) return;
    event.preventDefault();
    const sourceIndex = currentPlan.incomeExpense.lines.findIndex((line) => line.id === draggedIncomeId);
    const targetIndex = currentPlan.incomeExpense.lines.findIndex((line) => line.id === targetRow.dataset.incomeRow);
    if (sourceIndex < 0 || targetIndex < 0) return;
    rememberHistory();
    const [moved] = currentPlan.incomeExpense.lines.splice(sourceIndex, 1);
    currentPlan.incomeExpense.lines.splice(targetIndex, 0, moved);
    statusMessage = "Position verschoben";
    draggedIncomeId = null;
    renderAll();
  });
  document.addEventListener("dragend", () => {
    draggedIncomeId = null;
    document.querySelectorAll(".dragging-row, .drop-target-row").forEach((entry) => entry.classList.remove("dragging-row", "drop-target-row"));
  });
  document.addEventListener("pointerdown", (event) => {
    const marker = event.target.closest("[data-drag-marker]");
    if (!marker || event.button !== 0) return;
    event.preventDefault();
    rememberHistory();
    dragState = { marker: marker.dataset.dragMarker, chartId: marker.closest(".phase-chart")?.id || null };
    document.body.classList.add("dragging-phase-marker");
  });
  document.addEventListener("pointermove", (event) => {
    if (!dragState) return;
    const svg = dragState.chartId ? document.querySelector(`#${dragState.chartId} [data-phase-svg]`) : document.querySelector(".tab-panel.active [data-phase-svg]");
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const width = Number(svg.dataset.chartWidth || 960);
    const leftPadding = Number(svg.dataset.leftPadding || 82);
    const rightPadding = Number(svg.dataset.rightPadding || 32);
    const currentAge = Number(svg.dataset.currentAge || 36);
    const maximumAge = Number(svg.dataset.maxAge || 90);
    const plotX = Math.min(width - rightPadding, Math.max(leftPadding, ((event.clientX - rect.left) / Math.max(rect.width, 1)) * width));
    const age = currentAge + ((plotX - leftPadding) / Math.max(width - leftPadding - rightPadding, 1)) * Math.max(maximumAge - currentAge, 1);
    if (dragState.marker === "freedom") setFreedomTargetByAge(Math.round(age));
    if (dragState.marker === "pension") setPensionTargetByAge(Math.round(age));
    statusMessage = dragState.marker === "freedom" ? "Finanzielle Freiheit verschoben" : "Rentenbeginn verschoben";
    renderAll();
  });
  document.addEventListener("pointerup", () => { dragState = null; document.body.classList.remove("dragging-phase-marker"); });
  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      document.getElementById("global-customer-search")?.focus();
      return;
    }
    if (event.key === "Escape") {
      document.querySelector(".modal-backdrop:last-of-type")?.remove();
      document.getElementById("menu-drawer")?.remove();
      document.getElementById("info-popover")?.remove();
    }
    const marker = event.target.closest?.("[data-drag-marker]");
    if (!marker || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    rememberHistory();
    const direction = event.key === "ArrowRight" ? 1 : -1;
    const currentAge = Number(marker.dataset.markerAge || currentResult.forecast.pension.currentAge || 36);
    const minimumAge = Number(currentResult.forecast.pension.currentAge || 36);
    const maximumAge = Number(marker.getAttribute("aria-valuemax") || 90);
    const nextAge = Math.min(maximumAge, Math.max(minimumAge, Math.round(currentAge + direction)));
    if (marker.dataset.dragMarker === "freedom") setFreedomTargetByAge(nextAge);
    if (marker.dataset.dragMarker === "pension") setPensionTargetByAge(nextAge);
    statusMessage = marker.dataset.dragMarker === "freedom" ? `Finanzielle Freiheit auf ${nextAge} Jahre verschoben` : `Rentenbeginn auf ${nextAge} Jahre verschoben`;
    renderAll();
  });
  document.addEventListener("mouseover", (event) => {
    const point = event.target.closest("[data-tracking-point], [data-phase-point]");
    if (!point) return;
    const trackingHover = document.getElementById("tracking-hover");
    if (trackingHover && point.dataset.trackingPoint != null) trackingHover.textContent = `${point.dataset.value} · Punkt ${Number(point.dataset.trackingPoint) + 1}`;
    if (point.dataset.phasePoint != null) {
      const phaseRow = (currentResult.forecast.phaseMonthly || currentResult.forecast.monthly)[Number(point.dataset.phasePoint)];
      if (phaseRow && document.getElementById("phase-slider-readout")) document.getElementById("phase-slider-readout").textContent = `Monat ${phaseRow.monthIndex} · Nettovermögen ${formatEuro(phaseRow.netWorth)} · Passiv/Rente ${formatEuro(Number(phaseRow.passiveIncome || 0) + Number(phaseRow.pensionIncome || 0))}`;
    }
  });
  document.addEventListener("change", (event) => {
    if (event.target.id === "customer-sort") { customerDirectorySort = event.target.value; renderCustomers(); return; }
    if (event.target.matches("[data-customer-filter]")) { customerDirectoryFilter = event.target.dataset.customerFilter; renderCustomers(); return; }
    if (["scenario-compare-a", "scenario-compare-b"].includes(event.target.id)) { renderScenarioComparison(); return; }
    if (["forecast-table-years", "forecast-table-period"].includes(event.target.id)) { rememberHistory(); applyInputs(); statusMessage = "Forecast-Tabelle aktualisiert"; renderAll(); return; }
    if (autoRecalculationInputs.has(event.target.id) || event.target.matches("[data-return-type]")) { clearTimeout(autoRecalculationTimer); rememberHistory(); applyInputs(); statusMessage = "Annahme übernommen und neu berechnet"; renderAll(); return; }
    const isPlanEditor = event.target.matches("[data-income-id], [data-asset-id], [data-loan-id], [data-risk-id], [data-tracking-id], [data-note-id], [data-partner-field]") || ["customer-display-name", "customer-first-name", "customer-last-name", "customer-email", "customer-birth-date", "customer-case-label"].includes(event.target.id);
    if (isPlanEditor) { statusMessage = "Eingabe übernommen und neu berechnet"; renderAll(); }
  });
  document.addEventListener("click", async (event) => {
    const infoButton = event.target.closest("[data-info-key]");
    if (infoButton) { toggleInfoPopover(infoButton); return; }
    if (event.target.closest("[data-info-close]")) { document.getElementById("info-popover")?.remove(); return; }
    if (event.target.classList.contains("modal-backdrop")) { event.target.remove(); return; }
    const phaseStepButton = event.target.closest("[data-phase-step]");
    if (phaseStepButton) {
      const phaseRows = currentResult.forecast.phaseMonthly || currentResult.forecast.monthly;
      const maximumMonth = Math.max(phaseRows.length - 1, 0);
      currentPlan.forecastSettings.phaseMonth = Math.min(maximumMonth, Math.max(0, Number(currentPlan.forecastSettings.phaseMonth || 0) + parseNumber(phaseStepButton.dataset.phaseStep)));
      renderPhasePair("simulation");
      renderPhasePair("forecast");
      return;
    }
    const incomeModeButton = event.target.closest("[data-income-mode]");
    if (incomeModeButton) {
      currentPlan.uiSettings.incomeValueMode = incomeModeButton.dataset.incomeMode === "actual" ? "actual" : "plan";
      renderIncomeTable();
      scheduleDraftSave();
      return;
    }
    const householdAreaButton = event.target.closest("[data-select-household-template]");
    if (householdAreaButton) {
      openHouseholdEntryModal(householdAreaButton.dataset.householdFamily, householdAreaButton.dataset.selectHouseholdTemplate);
      return;
    }
    const customerFilter = event.target.closest("[data-customer-filter]");
    if (customerFilter) { customerDirectoryFilter = customerFilter.dataset.customerFilter; renderCustomers(); return; }
    const openCaseButton = event.target.closest("[data-open-case]");
    if (openCaseButton) { await openCase(openCaseButton.dataset.openCase); return; }
    const duplicateCaseButton = event.target.closest("[data-duplicate-case]");
    if (duplicateCaseButton) { openNewCustomerDialog(caseRecords.find((record) => record.id === duplicateCaseButton.dataset.duplicateCase)); return; }
    const archiveCaseButton = event.target.closest("[data-archive-case]");
    if (archiveCaseButton) {
      const record = caseRecords.find((entry) => entry.id === archiveCaseButton.dataset.archiveCase);
      if (record) await dataStore.archiveCase(record.id, !record.archived);
      await refreshRepositoryState();
      statusMessage = record?.archived ? "Fiktive Kundenakte reaktiviert" : "Fiktive Kundenakte archiviert";
      renderAll();
      return;
    }
    const compareVersionButton = event.target.closest("[data-compare-version]");
    if (compareVersionButton) { openVersionCompare(compareVersionButton.dataset.compareVersion); return; }
    const restoreVersionButton = event.target.closest("[data-restore-version]");
    if (restoreVersionButton) { closeModal("version-compare-modal"); openRestoreVersionDialog(restoreVersionButton.dataset.restoreVersion); return; }
    const confirmRestoreButton = event.target.closest("[data-confirm-restore]");
    if (confirmRestoreButton) {
      const restored = await dataStore.restoreVersion(confirmRestoreButton.dataset.confirmRestore);
      currentPlan = normalizePlan(restored.plan);
      lastPersistedPlan = serializeComparablePlan(currentPlan);
      closeModal("version-restore-modal");
      await refreshRepositoryState();
      statusMessage = `Version wiederhergestellt · neuer Stand v${currentPlan.versionNumber}`;
      renderAll();
      scheduleOneDriveSync();
      return;
    }
    const applyScenarioButton = event.target.closest("[data-apply-scenario]");
    if (applyScenarioButton) { await applyScenario(applyScenarioButton.dataset.applyScenario); return; }
    const updateScenarioButton = event.target.closest("[data-update-scenario]");
    if (updateScenarioButton) { openScenarioDialog(scenarioRecords.find((scenario) => scenario.id === updateScenarioButton.dataset.updateScenario)); return; }
    const duplicateScenarioButton = event.target.closest("[data-duplicate-scenario]");
    if (duplicateScenarioButton) { await duplicateScenario(duplicateScenarioButton.dataset.duplicateScenario); return; }
    const deleteScenarioButton = event.target.closest("[data-delete-scenario]");
    if (deleteScenarioButton) { openDeleteScenarioDialog(deleteScenarioButton.dataset.deleteScenario); return; }
    const confirmDeleteScenarioButton = event.target.closest("[data-confirm-delete-scenario]");
    if (confirmDeleteScenarioButton) {
      await dataStore.deleteScenario(confirmDeleteScenarioButton.dataset.confirmDeleteScenario);
      scenarioRecords = await dataStore.listScenarios(currentPlan.caseVersionId);
      auditRecords = await dataStore.listAuditEvents(currentPlan.caseVersionId);
      closeModal("scenario-delete-modal");
      statusMessage = "Szenario gelöscht";
      renderAll();
      scheduleOneDriveSync();
      return;
    }
    const downloadExportButton = event.target.closest("[data-download-export]");
    if (downloadExportButton) { await downloadHistoricalExport(downloadExportButton.dataset.downloadExport); return; }
    const deleteExportButton = event.target.closest("[data-delete-export]");
    if (deleteExportButton) { openDeleteExportDialog(deleteExportButton.dataset.deleteExport); return; }
    const confirmDeleteExportButton = event.target.closest("[data-confirm-delete-export]");
    if (confirmDeleteExportButton) {
      await dataStore.deleteExport(confirmDeleteExportButton.dataset.confirmDeleteExport);
      exportRecords = await dataStore.listExports(currentPlan.caseVersionId);
      auditRecords = await dataStore.listAuditEvents(currentPlan.caseVersionId);
      closeModal("export-delete-modal");
      statusMessage = "Export aus Verlauf gelöscht";
      renderAll();
      return;
    }
    const editAssetButton = event.target.closest("[data-edit-asset]");
    if (editAssetButton) { openAssetDetails(editAssetButton.dataset.editAsset); return; }
    const editLoanButton = event.target.closest("[data-edit-loan]");
    if (editLoanButton) { openLoanDetails(editLoanButton.dataset.editLoan); return; }
    const editRiskButton = event.target.closest("[data-edit-risk]");
    if (editRiskButton) { openRiskDetails(editRiskButton.dataset.editRisk); return; }
    const confirmDeleteEntryButton = event.target.closest("[data-confirm-delete-entry]");
    if (confirmDeleteEntryButton) { confirmDeleteEntry(confirmDeleteEntryButton.dataset.entryKind, confirmDeleteEntryButton.dataset.confirmDeleteEntry); return; }
    const openRemoteCaseButton = event.target.closest("[data-open-remote-case]");
    if (openRemoteCaseButton) { await inspectRemoteCase(openRemoteCaseButton.dataset.openRemoteCase); return; }
    const importRemoteCaseButton = event.target.closest("[data-import-remote-case]");
    if (importRemoteCaseButton) { await importRemoteCurrentCase(importRemoteCaseButton.dataset.importRemoteCase); return; }
    const tab = event.target.closest("[data-tab]");
    if (tab) { activateTab(tab.dataset.tab); document.getElementById("menu-drawer")?.remove(); window.scrollTo({ top: 0, behavior: "smooth" }); }
    const action = event.target.closest("[data-action]")?.dataset.action;
    if (action === "toggle-menu") { toggleMenuDrawer(); return; }
    if (action === "new-customer") { openNewCustomerDialog(); return; }
    if (action === "customer-editor-save") { await saveCustomerDialog(); return; }
    if (action === "customer-editor-cancel") { closeModal("customer-editor-modal"); return; }
    if (action === "new-scenario") { openScenarioDialog(); return; }
    if (action === "scenario-save") { await saveScenarioDialog(); return; }
    if (action === "scenario-cancel") { closeModal("scenario-editor-modal"); return; }
    if (action === "scenario-delete-cancel") { closeModal("scenario-delete-modal"); return; }
    if (action === "export-delete-cancel") { closeModal("export-delete-modal"); return; }
    if (action === "version-compare-close") { closeModal("version-compare-modal"); return; }
    if (action === "version-restore-cancel") { closeModal("version-restore-modal"); return; }
    if (action === "export-workspace") { await exportWorkspaceBackup(); return; }
    if (action === "onedrive-save-config") { await saveOneDriveConfig(); return; }
    if (action === "onedrive-sign-in") { await connectOneDrive(); return; }
    if (action === "onedrive-sync-now") { await runOneDriveSync({ interactive: true, reloadCurrentCase: true }); return; }
    if (action === "onedrive-sign-out") { await disconnectOneDrive(); return; }
    if (action === "connect-sync-folder") { await connectSyncFolder(); return; }
    if (action === "sync-current-case") { await syncCurrentCase(); return; }
    if (action === "restore-current-case") { await inspectRemoteCase(); return; }
    if (action === "sync-workspace-backup") { await syncWorkspaceBackup(); return; }
    if (action === "remote-compare-close") { closeModal("remote-compare-modal"); return; }
    if (action === "save-advisor-profile") { await saveAdvisorProfile(); return; }
    if (action === "duplicate-current-case") { openNewCustomerDialog(caseRecords.find((record) => record.id === currentPlan.caseVersionId)); return; }
    if (action === "archive-current-case") { await archiveCurrentCase(); return; }
    if (action === "delete-current-case") { openDeleteCurrentCaseDialog(); return; }
    if (action === "case-delete-cancel") { closeModal("case-delete-modal"); return; }
    if (action === "case-delete-confirm") { await deleteCurrentCase(); return; }
    if (action === "add-partner") { rememberHistory(); currentPlan.customer.partner = { firstName: "Fiktiv", lastName: "Partner", email: "", birthDate: "" }; statusMessage = "Fiktive Partnerperson ergänzt"; renderAll(); return; }
    if (action === "remove-partner") { openRemovePartnerDialog(); return; }
    if (action === "partner-delete-cancel") { closeModal("partner-delete-modal"); return; }
    if (action === "partner-delete-confirm") { rememberHistory(); currentPlan.customer.partner = null; closeModal("partner-delete-modal"); statusMessage = "Partnerdaten aus aktuellem Entwurf entfernt"; renderAll(); return; }
    if (action === "reset-cancel") { closeModal("reset-case-modal"); return; }
    if (action === "asset-detail-save") { saveAssetDetails(); return; }
    if (action === "asset-detail-cancel") { closeModal("asset-detail-modal"); return; }
    if (action === "loan-detail-save") { saveLoanDetails(); return; }
    if (action === "loan-detail-cancel") { closeModal("loan-detail-modal"); return; }
    if (action === "risk-detail-save") { saveRiskDetails(); return; }
    if (action === "risk-detail-cancel") { closeModal("risk-detail-modal"); return; }
    if (action === "entry-delete-cancel") { closeModal("entry-delete-modal"); return; }
    if (action === "reset-confirm") {
      const identity = clone(currentPlan.customer);
      const caseVersionId = currentPlan.caseVersionId;
      const versionNumber = currentPlan.versionNumber;
      currentPlan = normalizePlan(clone(defaultPlan));
      currentPlan.caseVersionId = caseVersionId;
      currentPlan.versionNumber = versionNumber;
      currentPlan.customer = identity;
      historyStack = [];
      redoStack = [];
      closeModal("reset-case-modal");
      statusMessage = "Fiktive Arbeitskopie zurückgesetzt · noch nicht als Version gespeichert";
      renderAll();
      return;
    }
    if (action === "recalculate") { rememberHistory(); applyInputs(); statusMessage = "Berechnung aktualisiert"; renderAll(); }
    if (action === "undo") undoChange();
    if (action === "redo") redoChange();
    if (action === "focus-household-entry") { openHouseholdEntryModal("income", templatesForFamily("income")[0]?.id); return; }
    if (action === "household-entry-save") { saveHouseholdEntryModal(); return; }
    if (action === "household-entry-cancel") { closeModal("household-entry-modal"); return; }
    if (action === "reset-actual-overrides") {
      rememberHistory();
      currentPlan.incomeExpense.lines.forEach((line) => { line.actualMode = "linked"; line.actualMonthly = [...line.monthly]; });
      statusMessage = "Alle optionalen Abweichungen wurden gelöscht";
      renderAll();
      return;
    }
    if (action === "manage-income-sections") { openIncomeSectionManager(); return; }
    if (action === "income-section-save") { saveIncomeSectionManager(); return; }
    if (action === "income-section-cancel") { closeModal("income-section-modal"); return; }
    if (action === "income-section-reset") {
      rememberHistory();
      currentPlan.incomeExpense.sectionSettings = {};
      closeModal("income-section-modal");
      statusMessage = "Standardansicht der Abschnitte wiederhergestellt";
      renderAll();
      return;
    }
    if (action === "income-schedule-save") { saveIncomeScheduleEditor(); return; }
    if (action === "income-schedule-cancel") { closeModal("income-schedule-modal"); return; }
    if (action === "add-income") addIncomeLine();
    if (action === "add-asset") addAsset();
    if (action === "add-loan") addLoan();
    if (action === "add-risk") addRisk();
    if (action === "add-tracking") addTracking();
    if (action === "add-note") addNote();
    if (action === "collapse-income-all") { currentPlan.incomeExpense.lines.forEach((line) => collapsedIncomeGroups.add(`${line.section || typeLabels[line.kind] || "Sonstiges"}::${line.group || "Sonstiges"}`)); renderIncomeTable(); }
    if (action === "expand-income-all") { collapsedIncomeGroups.clear(); renderIncomeTable(); }
    if (action === "toggle-rent-settings") { const panel = document.getElementById("rent-settings-panel"); panel.hidden = !panel.hidden; }
    if (action === "open-rente-settings") openRenteSettings();
    if (action === "rente-save") { rememberHistory(); saveRenteSettings(); }
    if (action === "rente-cancel") closeModal("rente-settings-modal");
    if (action === "open-fresh-money") openFreshMoneyEditor();
    if (action === "fresh-money-save") { rememberHistory(); saveFreshMoneyEditor(); }
    if (action === "fresh-money-cancel") closeModal("fresh-money-modal");
    if (action === "fresh-money-reset") { document.querySelectorAll("[data-fresh-money]").forEach((input) => { input.value = ""; }); updateFreshMoneyTotals(); }
    if (action === "open-withdrawal-settings") openWithdrawalSettings();
    if (action === "withdrawal-settings-save") { rememberHistory(); saveWithdrawalSettings(); }
    if (action === "withdrawal-settings-cancel") closeModal("withdrawal-settings-modal");
    if (action === "toggle-networth-settings") openNetworthSettings();
    if (action === "networth-save") { rememberHistory(); saveNetworthSettings(); }
    if (action === "networth-cancel") closeModal("networth-settings-modal");
    if (action === "edit-fid-categories") openFidEditor();
    if (action === "fid-save") { rememberHistory(); saveFidEditor(); }
    if (action === "fid-cancel") closeModal("fid-editor-modal");
    if (action === "focus-risk-contracts") document.getElementById("risk-contracts-body")?.closest(".panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
    if (action === "analysis-auto-fit") setAnalysisColumnMode("auto");
    if (action === "analysis-reset-columns") setAnalysisColumnMode("default");
    if (action === "export-forecast-csv") await exportForecastCsv();
    const toggleIncomeGroup = event.target.closest("[data-toggle-income-group]");
    if (toggleIncomeGroup) { const key = toggleIncomeGroup.dataset.toggleIncomeGroup; if (collapsedIncomeGroups.has(key)) collapsedIncomeGroups.delete(key); else collapsedIncomeGroups.add(key); renderIncomeTable(); }
    const editIncomeSchedule = event.target.closest("[data-edit-income-schedule]");
    if (editIncomeSchedule) { openIncomeScheduleEditor(editIncomeSchedule.dataset.editIncomeSchedule); return; }
    const resetIncomeActual = event.target.closest("[data-reset-income-actual]");
    if (resetIncomeActual) {
      const line = getLine(resetIncomeActual.dataset.resetIncomeActual);
      if (line) {
        rememberHistory();
        line.actualMode = "linked";
        line.actualMonthly = [...line.monthly];
        statusMessage = `Abweichung für „${line.label}“ gelöscht`;
        renderAll();
      }
      return;
    }
    if (event.target.closest("#save-local")) { rememberHistory(); await saveLocal(); }
    if (event.target.closest("#reset-local")) openResetDialog();
    if (event.target.closest("#export-json")) await exportPlan();
    if (event.target.closest("#export-package")) await exportPackage();
    if (event.target.closest("#export-csv")) await exportCashflowCsv();
    if (event.target.closest("#export-forecast-csv")) await exportForecastCsv();
    if (event.target.closest("#export-excel")) await exportExcel();
    if (event.target.closest("#export-print")) await printReport();
    const removeIncome = event.target.closest("[data-remove-income]");
    if (removeIncome) openDeleteEntryDialog("income", removeIncome.dataset.removeIncome);
    const duplicateIncome = event.target.closest("[data-duplicate-income]");
    if (duplicateIncome) { const line = getLine(duplicateIncome.dataset.duplicateIncome); if (line) { rememberHistory(); currentPlan.incomeExpense.lines.push({ ...clone(line), id: `line-${Date.now()}`, label: `${line.label} (Kopie)` }); renderAll(); } }
    const removeAsset = event.target.closest("[data-remove-asset]");
    if (removeAsset) openDeleteEntryDialog("asset", removeAsset.dataset.removeAsset);
    const removeLoan = event.target.closest("[data-remove-loan]");
    if (removeLoan) openDeleteEntryDialog("loan", removeLoan.dataset.removeLoan);
    const removeRisk = event.target.closest("[data-remove-risk]");
    if (removeRisk) openDeleteEntryDialog("risk", removeRisk.dataset.removeRisk);
    const removeTracking = event.target.closest("[data-remove-tracking]");
    if (removeTracking) openDeleteEntryDialog("tracking", removeTracking.dataset.removeTracking);
    const removeNote = event.target.closest("[data-remove-note]");
    if (removeNote) openDeleteEntryDialog("note", removeNote.dataset.removeNote);
  });
  document.getElementById("import-json").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      if (file.size > MAX_CUSTOMER_PACKAGE_BYTES) throw new Error("Kundenpaket ist größer als 5 MB");
      const payload = JSON.parse(await file.text());
      if (!payload.manifest) throw new Error("Nur versionierte Kundenpakete mit Manifest und SHA-256-Prüfsumme werden importiert");
      const verification = await verifyCustomerPackage(payload);
      if (!verification.valid) throw new Error((verification.errors || ["Prüfsumme des Datenpakets stimmt nicht"]).join("; "));
      const imported = normalizePlan(assertImportablePlan(verification.plan));
      assertImportablePlan(imported);
      const saved = await dataStore.createCase(imported, { ...imported.customer, displayName: `${imported.customer.displayName || "Fiktiver Testfall"} – Import` });
      await openCase(saved.plan.caseVersionId, "customer");
      statusMessage = "Datenpaket als neue lokale Testakte importiert";
      renderAll();
    } catch (error) {
      statusMessage = `Import fehlgeschlagen: ${error.message}`;
      setText("status", statusMessage);
    }
    event.target.value = "";
  });
  document.getElementById("import-workspace")?.addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      if (file.size > MAX_WORKSPACE_BACKUP_BYTES) throw new Error("Arbeitsplatzsicherung ist größer als 50 MB");
      await importWorkspaceFile(file);
    } catch (error) { statusMessage = `Sicherung konnte nicht eingelesen werden: ${error.message}`; setText("status", statusMessage); }
    event.target.value = "";
  });
}

async function start() {
  defaultPlan = normalizePlan({
    caseVersionId: "blank-template",
    customer: { displayName: "Neue Kundenakte", birthDate: "", caseLabel: "Noch nicht benannt" },
    assets: [],
    liabilities: [],
    incomeExpense: { taxRate: 0, monthlyDepreciation: 0, lines: [] },
    forecastSettings: { withdrawalYears: 30, withdrawalInterestRate: 0, annualReturns: {} },
    riskContracts: [],
    trackingSnapshots: [],
    notes: []
  });
  await dataStore.initialize();
  databaseReady = true;
  await initializeOneDriveSync({ syncOnStart: true });
  advisorProfile = await dataStore.getSetting("advisorProfile", null);
  if (!advisorProfile) {
    advisorProfile = { installationId: globalThis.crypto?.randomUUID?.() || `installation-${Date.now()}`, displayName: "Lokaler Berater", organization: "", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    await dataStore.setSetting("advisorProfile", advisorProfile);
  }
  let records = await dataStore.listCases({ includeArchived: true });
  if (!records.length) {
    const legacyPayload = localStorage.getItem(storageKey);
    const legacyPlan = legacyPayload ? normalizePlan(JSON.parse(legacyPayload)) : null;
    const initial = legacyPlan || makeBlankPlan();
    await dataStore.saveCase(initial, { preserveVersion: true, action: legacyPlan ? "migration.localStorage" : "case.created", summary: legacyPlan ? "Früheren lokalen Stand übernommen" : "Leere Kundenakte angelegt" });
    if (legacyPlan) localStorage.setItem(migrationKey, new Date().toISOString());
    records = await dataStore.listCases({ includeArchived: true });
  }
  const activeCaseId = await dataStore.getSetting("activeCaseId", records[0]?.id);
  const activeRecord = await dataStore.getCase(activeCaseId) || records[0];
  const draft = await dataStore.getDraft(activeRecord.id);
  const useDraft = draft && String(draft.updatedAt || "") > String(activeRecord.updatedAt || "");
  const persistedPlan = normalizePlan(activeRecord.plan);
  currentRecordHash = activeRecord.contentHash || null;
  currentPlan = normalizePlan(useDraft ? draft.plan : persistedPlan);
  lastPersistedPlan = serializeComparablePlan(persistedPlan);
  syncDirectoryHandle = await dataStore.getSetting("syncDirectoryHandle", null);
  if (syncDirectoryHandle) {
    try {
      const permission = await syncDirectoryHandle.queryPermission?.({ mode: "readwrite" });
      if (permission === "granted") {
        remoteCaseRecords = await listDirectoryCases(syncDirectoryHandle);
        syncMessage = `${remoteCaseRecords.length} externe Akte${remoteCaseRecords.length === 1 ? "" : "n"}`;
      } else syncMessage = "Berechtigung erneuern";
    } catch {
      syncDirectoryHandle = null;
      syncMessage = "Nicht verbunden";
    }
  }
  await refreshRepositoryState();
  statusMessage = useDraft ? "Automatisch gesicherten Entwurf wiederhergestellt" : "Lokale Datenbank bereit";
  bindEvents();
  renderAll();
  document.getElementById("startup-warning").hidden = true;
  setText("draft-status", useDraft ? "Ungespeicherter Entwurf aktiv" : "Alle Änderungen lokal geschützt");
}

start().catch((error) => setText("status", `Fehler beim Laden: ${error.message}`));
