import { MONTH_NAMES } from "./calculation-engine.js";
import { SAVINGS_HORIZONS, getHouseholdTemplate, householdFamilyForKind, savingsHorizonForLine } from "./household-categories.js";

export const HOUSEHOLD_FREQUENCIES = [
  { id: "monthly", label: "Monatlich" },
  { id: "quarterly", label: "Vierteljährlich" },
  { id: "semiannual", label: "Halbjährlich" },
  { id: "yearly", label: "Jährlich" },
  { id: "oneTime", label: "Einmalig" }
];

const supportedFrequencies = new Set([...HOUSEHOLD_FREQUENCIES.map((entry) => entry.id), "custom"]);
const outflowKinds = new Set(["privateExpense", "savings", "objectExpense", "businessExpense", "taxReserve"]);

function numberValue(value) {
  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? numericValue : 0;
}

function roundMoney(value) {
  return Math.round((numberValue(value) + Number.EPSILON) * 100) / 100;
}

export function clampMonthIndex(value, fallback = 0) {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) return fallback;
  return Math.max(0, Math.min(11, Math.trunc(numericValue)));
}

export function createScheduledMonthlyValues(amount, frequency = "monthly", startMonth = 0, endMonth = 11) {
  const monthly = Array(12).fill(0);
  const numericAmount = numberValue(amount);
  const start = clampMonthIndex(startMonth, 0);
  const end = Math.max(start, clampMonthIndex(endMonth, 11));
  if (frequency === "oneTime" || frequency === "yearly") {
    monthly[start] = numericAmount;
    return monthly;
  }
  const interval = frequency === "quarterly" ? 3 : frequency === "semiannual" ? 6 : 1;
  for (let monthIndex = start; monthIndex <= end; monthIndex += interval) monthly[monthIndex] = numericAmount;
  return monthly;
}

export function inferHouseholdSchedule(monthly = []) {
  const values = Array.from({ length: 12 }, (_, monthIndex) => numberValue(monthly[monthIndex]));
  const activeMonths = values.map((value, monthIndex) => ({ value, monthIndex })).filter((entry) => entry.value !== 0);
  if (!activeMonths.length) return { frequency: "monthly", startMonth: 0, endMonth: 11 };
  if (activeMonths.length === 1) return { frequency: "oneTime", startMonth: activeMonths[0].monthIndex, endMonth: activeMonths[0].monthIndex };
  const sameAmount = activeMonths.every((entry) => entry.value === activeMonths[0].value);
  const fullMonthlyRange = sameAmount && activeMonths.every((entry, index) => index === 0 || entry.monthIndex === activeMonths[index - 1].monthIndex + 1);
  if (fullMonthlyRange) return { frequency: "monthly", startMonth: activeMonths[0].monthIndex, endMonth: activeMonths.at(-1).monthIndex };
  const quarterlyRange = sameAmount && activeMonths.every((entry, index) => index === 0 || entry.monthIndex === activeMonths[index - 1].monthIndex + 3);
  if (quarterlyRange) return { frequency: "quarterly", startMonth: activeMonths[0].monthIndex, endMonth: activeMonths.at(-1).monthIndex };
  const semiannualRange = sameAmount && activeMonths.every((entry, index) => index === 0 || entry.monthIndex === activeMonths[index - 1].monthIndex + 6);
  if (semiannualRange) return { frequency: "semiannual", startMonth: activeMonths[0].monthIndex, endMonth: activeMonths.at(-1).monthIndex };
  return { frequency: "custom", startMonth: activeMonths[0].monthIndex, endMonth: activeMonths.at(-1).monthIndex };
}

export function normalizeHouseholdSchedule(line = {}) {
  const inferred = inferHouseholdSchedule(line.monthly);
  const frequency = supportedFrequencies.has(line.frequency) ? line.frequency : inferred.frequency;
  const startMonth = clampMonthIndex(line.startMonth, inferred.startMonth);
  const endMonth = Math.max(startMonth, clampMonthIndex(line.endMonth, inferred.endMonth));
  return { frequency, startMonth, endMonth };
}

export function householdScheduleLabel(line = {}) {
  const { frequency, startMonth, endMonth } = normalizeHouseholdSchedule(line);
  if (frequency === "custom") return "Individuell";
  const frequencyLabel = HOUSEHOLD_FREQUENCIES.find((entry) => entry.id === frequency)?.label || "Monatlich";
  if (["oneTime", "yearly"].includes(frequency)) return `${frequencyLabel} · ${MONTH_NAMES[startMonth].slice(0, 3)}`;
  if (startMonth === 0 && endMonth === 11) return frequencyLabel;
  return `${frequencyLabel} · ${MONTH_NAMES[startMonth].slice(0, 3)}–${MONTH_NAMES[endMonth].slice(0, 3)}`;
}

export function householdActualMode(line = {}) {
  if (line.actualMode === "manual") return "manual";
  if (line.actualMode === "linked") return "linked";
  const planned = Array.from({ length: 12 }, (_, monthIndex) => numberValue(line.monthly?.[monthIndex]));
  const actual = Array.from({ length: 12 }, (_, monthIndex) => numberValue(line.actualMonthly?.[monthIndex]));
  const hasRecordedActual = actual.some((value) => value !== 0);
  const differsFromEntry = actual.some((value, monthIndex) => value !== planned[monthIndex]);
  return hasRecordedActual && differsFromEntry ? "manual" : "linked";
}

export function householdLineSeries(line = {}, mode = "plan") {
  const source = mode === "actual" && householdActualMode(line) === "manual" ? line.actualMonthly : line.monthly;
  const share = line.share == null ? 1 : Math.max(numberValue(line.share), 0);
  return Array.from({ length: 12 }, (_, monthIndex) => roundMoney(numberValue(source?.[monthIndex]) * share));
}

export function analyzeHousehold(lines = [], options = {}) {
  const monthly = Array.from({ length: 12 }, (_, monthIndex) => ({
    month: MONTH_NAMES[monthIndex],
    planIncome: 0,
    actualIncome: 0,
    planExpense: 0,
    actualExpense: 0,
    planBalance: 0,
    actualBalance: 0
  }));
  const categories = new Map();
  const hasManualTaxReserve = lines.some((line) => line.kind === "taxReserve");

  for (const line of lines) {
    const family = householdFamilyForKind(line.kind);
    const isExpense = family === "expense" && outflowKinds.has(line.kind);
    if (family !== "income" && !isExpense) continue;
    const planSeries = householdLineSeries(line, "plan");
    const actualSeries = householdLineSeries(line, "actual");
    const template = getHouseholdTemplate(line.householdTemplateId);
    const category = template?.group === "Versicherungen" ? "Versicherungen" : template?.category || line.group || line.section || "Sonstiges";
    if (!categories.has(category)) categories.set(category, { category, family, plan: 0, actual: 0 });
    const categoryEntry = categories.get(category);
    planSeries.forEach((value, monthIndex) => {
      const actualValue = actualSeries[monthIndex];
      categoryEntry.plan += value;
      categoryEntry.actual += actualValue;
      if (family === "income") {
        monthly[monthIndex].planIncome += value;
        monthly[monthIndex].actualIncome += actualValue;
      } else {
        monthly[monthIndex].planExpense += value;
        monthly[monthIndex].actualExpense += actualValue;
      }
    });
  }

  const insurancePlanMonthly = Array.from({ length: 12 }, (_, monthIndex) => numberValue(options.insurancePlanMonthly?.[monthIndex]));
  const insuranceActualMonthly = Array.from({ length: 12 }, (_, monthIndex) => numberValue(options.insuranceActualMonthly?.[monthIndex]));
  if (insurancePlanMonthly.some(Boolean) || insuranceActualMonthly.some(Boolean)) {
    if (!categories.has("Versicherungen")) categories.set("Versicherungen", { category: "Versicherungen", family: "expense", plan: 0, actual: 0, automatic: true });
    const insuranceCategory = categories.get("Versicherungen");
    insurancePlanMonthly.forEach((planValue, monthIndex) => {
      const actualValue = insuranceActualMonthly[monthIndex];
      insuranceCategory.plan += planValue;
      insuranceCategory.actual += actualValue;
      insuranceCategory.automatic = true;
      insuranceCategory.automaticLabel = options.insuranceActualAssumed ? "aus Absicherung · Ist angenommen" : "aus Absicherung";
      monthly[monthIndex].planExpense += planValue;
      monthly[monthIndex].actualExpense += actualValue;
    });
  }

  if (!hasManualTaxReserve) {
    const taxPlanMonthly = Array.from({ length: 12 }, (_, monthIndex) => numberValue(options.taxPlanMonthly?.[monthIndex]));
    const taxActualMonthly = Array.from({ length: 12 }, (_, monthIndex) => numberValue(options.taxActualMonthly?.[monthIndex]));
    if (taxPlanMonthly.some(Boolean) || taxActualMonthly.some(Boolean)) {
      categories.set("Steuerrücklage", { category: "Steuerrücklage", family: "expense", plan: 0, actual: 0, automatic: true, automaticLabel: "Prozentreserve · Näherung" });
      const taxCategory = categories.get("Steuerrücklage");
      taxPlanMonthly.forEach((planValue, monthIndex) => {
        const actualValue = taxActualMonthly[monthIndex];
        taxCategory.plan += planValue;
        taxCategory.actual += actualValue;
        monthly[monthIndex].planExpense += planValue;
        monthly[monthIndex].actualExpense += actualValue;
      });
    }
  }

  monthly.forEach((entry) => {
    entry.planIncome = roundMoney(entry.planIncome);
    entry.actualIncome = roundMoney(entry.actualIncome);
    entry.planExpense = roundMoney(entry.planExpense);
    entry.actualExpense = roundMoney(entry.actualExpense);
    entry.planBalance = roundMoney(entry.planIncome - entry.planExpense);
    entry.actualBalance = roundMoney(entry.actualIncome - entry.actualExpense);
  });

  const annual = monthly.reduce((totals, entry) => {
    totals.planIncome += entry.planIncome;
    totals.actualIncome += entry.actualIncome;
    totals.planExpense += entry.planExpense;
    totals.actualExpense += entry.actualExpense;
    totals.planBalance += entry.planBalance;
    totals.actualBalance += entry.actualBalance;
    return totals;
  }, { planIncome: 0, actualIncome: 0, planExpense: 0, actualExpense: 0, planBalance: 0, actualBalance: 0 });
  Object.keys(annual).forEach((key) => { annual[key] = roundMoney(annual[key]); });

  const categoryEntries = [...categories.values()].map((entry) => {
    const plan = roundMoney(entry.plan);
    const actual = roundMoney(entry.actual);
    return {
      ...entry,
      plan,
      actual,
      remaining: roundMoney(plan - actual),
      usageRate: plan > 0 ? roundMoney((actual / plan) * 100) : actual > 0 ? 100 : 0
    };
  }).sort((first, second) => {
    if (first.family !== second.family) return first.family === "expense" ? -1 : 1;
    return Math.max(second.actual, second.plan) - Math.max(first.actual, first.plan);
  });

  return { monthly, annual, categories: categoryEntries };
}

export function analyzeSavingsAllocation(lines = []) {
  const horizonEntries = SAVINGS_HORIZONS.map((horizon) => ({ ...horizon, plan: 0, actual: 0, categories: new Map() }));
  const horizonMap = new Map(horizonEntries.map((entry) => [entry.id, entry]));

  for (const line of lines.filter((entry) => entry.kind === "savings")) {
    const horizon = horizonMap.get(savingsHorizonForLine(line)) || horizonMap.get("medium");
    const template = getHouseholdTemplate(line.householdTemplateId);
    const category = template?.group || line.group || "Sonstiges";
    const plan = roundMoney(householdLineSeries(line, "plan").reduce((total, value) => total + value, 0));
    const actual = roundMoney(householdLineSeries(line, "actual").reduce((total, value) => total + value, 0));
    horizon.plan += plan;
    horizon.actual += actual;
    horizon.categories.set(category, roundMoney((horizon.categories.get(category) || 0) + plan));
  }

  const planTotal = roundMoney(horizonEntries.reduce((total, entry) => total + entry.plan, 0));
  const actualTotal = roundMoney(horizonEntries.reduce((total, entry) => total + entry.actual, 0));
  return {
    planTotal,
    actualTotal,
    horizons: horizonEntries.map((entry) => ({
      ...entry,
      plan: roundMoney(entry.plan),
      actual: roundMoney(entry.actual),
      shareOfPlan: planTotal ? roundMoney((entry.plan / planTotal) * 100) : 0,
      categories: [...entry.categories.entries()].map(([label, value]) => ({ label, value })).sort((first, second) => second.value - first.value)
    }))
  };
}
