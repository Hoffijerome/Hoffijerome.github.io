export const MONTH_NAMES = [
  "Januar",
  "Februar",
  "März",
  "April",
  "Mai",
  "Juni",
  "Juli",
  "August",
  "September",
  "Oktober",
  "November",
  "Dezember"
];

export const CALCULATION_POLICY_VERSION = "original-aligned-1.0";

const ASSET_TYPES = new Set(["liquidity", "property", "security", "crypto", "preciousMetal", "pension", "participation"]);
const INCOME_KINDS = new Set(["activeIncome", "passiveIncome", "pensionIncome", "privateExpense", "savings", "objectExpense", "businessExpense", "depreciation", "taxReserve"]);
const RISK_TYPES = new Set(["death", "disability"]);
const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function roundMoney(value) {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) return numericValue;
  return Math.sign(numericValue) * Math.round((Math.abs(numericValue) + Number.EPSILON) * 100) / 100;
}

function sum(values) {
  return values.reduce((total, value) => total + Number(value || 0), 0);
}

function parseMonthDate(value, fallback = new Date()) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/);
  if (match) {
    const year = Number(match[1]);
    const monthIndex = Number(match[2]) - 1;
    if (year > 1900 && monthIndex >= 0 && monthIndex <= 11) return { year, monthIndex, iso: `${match[1]}-${match[2]}-01` };
  }
  const year = fallback.getFullYear();
  const monthIndex = fallback.getMonth();
  return { year, monthIndex, iso: `${year}-${String(monthIndex + 1).padStart(2, "0")}-01` };
}

function projectionStart(plan) {
  return parseMonthDate(plan.forecastSettings?.projectionStartDate);
}

function forecastReferenceYear(plan) {
  return projectionStart(plan).year;
}

function monthOffsetBetween(start, target) {
  return (target.year - start.year) * 12 + target.monthIndex - start.monthIndex;
}

function contractIsActiveOnDate(contract, referenceDate) {
  return (!contract.startDate || contract.startDate <= referenceDate) && (!contract.endDate || contract.endDate >= referenceDate);
}

function contractIsActiveDuringMonth(contract, year, monthIndex) {
  const monthNumber = String(monthIndex + 1).padStart(2, "0");
  const monthStart = `${year}-${monthNumber}-01`;
  const monthEndDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const monthEnd = `${year}-${monthNumber}-${String(monthEndDay).padStart(2, "0")}`;
  return (!contract.startDate || contract.startDate <= monthEnd) && (!contract.endDate || contract.endDate >= monthStart);
}

function forecastMonth(start, monthOffset) {
  const normalizedStart = typeof start === "number" ? { year: start, monthIndex: 0 } : start;
  const date = new Date(Date.UTC(normalizedStart.year, normalizedStart.monthIndex + monthOffset, 1));
  return { year: date.getUTCFullYear(), monthIndex: date.getUTCMonth() };
}

function insurancePremiumForYear(contract, year) {
  const basePremium = Math.max(Number(contract.monthlyPremium || 0), 0);
  const increase = Number(contract.annualIncrease || 0);
  const startYear = Number(String(contract.startDate || "").slice(0, 4));
  const elapsedYears = Number.isFinite(startYear) ? Math.max(0, year - startYear) : 0;
  return basePremium * Math.pow(1 + increase, elapsedYears);
}

function monthlyInsurancePremium(plan, monthIndex, year = forecastReferenceYear(plan)) {
  return roundMoney(sum((plan.riskContracts || [])
    .filter((contract) => contractIsActiveDuringMonth(contract, year, monthIndex))
    .map((contract) => insurancePremiumForYear(contract, year))));
}

function monthlyAmount(line, monthIndex) {
  const share = line.share == null ? 1 : Math.max(Number(line.share) || 0, 0);
  if (Array.isArray(line.monthly)) {
    return Number(line.monthly[monthIndex] || 0) * share;
  }
  return Number(line.amount || 0) * share;
}

export function calculateBalance(plan) {
  const grossAssets = roundMoney(sum((plan.assets || []).map((asset) => Math.max(Number(asset.currentValue || 0), 0))));
  const debtTotal = roundMoney(sum((plan.liabilities || []).map((liability) => Math.max(Number(liability.remainingBalance || 0), 0))));
  const liabilities = roundMoney(-debtTotal);

  const byType = {};
  for (const asset of plan.assets || []) {
    byType[asset.type] = roundMoney((byType[asset.type] || 0) + Math.max(Number(asset.currentValue || 0), 0));
  }

  return {
    grossAssets,
    liabilities,
    netWorth: roundMoney(grossAssets + liabilities),
    byType,
    assetShares: Object.fromEntries(
      Object.entries(byType).map(([type, value]) => [type, grossAssets ? roundMoney((value / grossAssets) * 100) : 0])
    )
  };
}

export function calculateCashflow(plan) {
  const lines = plan.incomeExpense?.lines || [];
  const monthly = MONTH_NAMES.map((month, monthIndex) => {
    const totals = {
      activeIncome: 0,
      passiveIncome: 0,
      pensionIncome: 0,
      privateExpense: 0,
      savings: 0,
      objectExpense: 0,
      businessExpense: 0,
      depreciation: 0,
      taxReserve: 0
    };

    for (const line of lines) {
      if (line.kind in totals) {
        totals[line.kind] += monthlyAmount(line, monthIndex);
      }
    }

    const grossIncome = totals.activeIncome + totals.passiveIncome + totals.pensionIncome;
    const taxRate = Number(plan.incomeExpense?.taxRate || 0);
    const monthlyDepreciation = totals.depreciation || Number(plan.incomeExpense?.monthlyDepreciation || 0);
    const taxBase = Math.max(grossIncome - monthlyDepreciation, 0);
    const hasManualTaxReserve = lines.some((line) => line.kind === "taxReserve");
    const taxReserve = hasManualTaxReserve ? totals.taxReserve : taxBase * taxRate;
    const taxReserveSource = hasManualTaxReserve ? "manual" : taxRate > 0 ? "rate" : "none";
    const netIncome = grossIncome - taxReserve;
    const manualPrivateExpense = totals.privateExpense;
    const insuranceExpense = monthlyInsurancePremium(plan, monthIndex);
    const privateExpense = manualPrivateExpense + insuranceExpense;
    const cashflow = netIncome - privateExpense - totals.savings - totals.objectExpense - totals.businessExpense;

    return {
      month,
      ...Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, roundMoney(value)])),
      depreciation: roundMoney(monthlyDepreciation),
      grossIncome: roundMoney(grossIncome),
      taxBase: roundMoney(taxBase),
      taxReserve: roundMoney(taxReserve),
      taxReserveSource,
      netIncome: roundMoney(netIncome),
      manualPrivateExpense: roundMoney(manualPrivateExpense),
      insuranceExpense: roundMoney(insuranceExpense),
      privateExpense: roundMoney(privateExpense),
      cashflow: roundMoney(cashflow)
    };
  });

  const annual = Object.fromEntries(
    ["activeIncome", "passiveIncome", "pensionIncome", "grossIncome", "taxReserve", "netIncome", "manualPrivateExpense", "insuranceExpense", "privateExpense", "savings", "objectExpense", "businessExpense", "cashflow"].map((key) => [
      key,
      roundMoney(sum(monthly.map((entry) => entry[key])))
    ])
  );

  return {
    monthly,
    annual,
    averageCashflow: roundMoney(sum(monthly.map((entry) => entry.cashflow)) / monthly.length),
    privateExpenses: monthly[0]?.privateExpense || 0,
    insuranceExpenses: monthly[0]?.insuranceExpense || 0,
    passiveIncome: monthly[0]?.passiveIncome || 0
  };
}

export function calculateLoanSchedule(plan, months = 12) {
  return (plan.liabilities || []).map((loan) => {
    let balance = Number(loan.remainingBalance || 0);
    const openingPrincipal = balance;
    const repaymentMode = ["annuity", "fixed-principal", "interest-only", "declining-rate"].includes(loan.repaymentMode) ? loan.repaymentMode : "declining-rate";
    const contractualPayment = Math.max(0, Number(loan.monthlyPayment || 0));
    const repaymentFreeMonths = Math.max(0, Number(loan.repaymentFreeMonths || 0));
    const termMonths = Math.max(0, Number(loan.termMonths || 0));
    const extraRepayments = Array.isArray(loan.extraRepayments) ? loan.extraRepayments : [];
    const schedule = [];
    const start = projectionStart(plan);
    let activeMonthIndex = 0;

    for (let monthIndex = 1; monthIndex <= months; monthIndex += 1) {
      const openingBalance = balance;
      const calendarMonth = forecastMonth(start, monthIndex - 1);
      const contractActive = contractIsActiveDuringMonth(loan, calendarMonth.year, calendarMonth.monthIndex);
      if (!contractActive || openingBalance <= 0) {
        schedule.push({
          monthIndex,
          calendarYear: calendarMonth.year,
          calendarMonth: calendarMonth.monthIndex + 1,
          contractActive,
          openingBalance: roundMoney(openingBalance),
          interest: 0,
          interestPaid: 0,
          uncoveredInterest: 0,
          regularRepayment: 0,
          extraRepayment: 0,
          repayment: 0,
          payment: 0,
          closingBalance: roundMoney(openingBalance)
        });
        continue;
      }
      activeMonthIndex += 1;
      const interest = openingBalance * Number(loan.interestRate || 0) / 12;
      let regularRepayment = 0;
      let scheduledPayment = interest;
      let uncoveredInterest = 0;
      if (activeMonthIndex > repaymentFreeMonths && openingBalance > 0) {
        if (repaymentMode === "annuity") {
          const annuity = contractualPayment || openingPrincipal * (Number(loan.interestRate || 0) + Number(loan.repaymentRate || 0)) / 12;
          scheduledPayment = Math.max(0, annuity);
          regularRepayment = Math.max(0, annuity - interest);
          uncoveredInterest = Math.max(0, interest - scheduledPayment);
        } else if (repaymentMode === "fixed-principal") {
          regularRepayment = openingPrincipal * Number(loan.repaymentRate || 0) / 12;
        } else if (repaymentMode === "declining-rate") {
          regularRepayment = openingBalance * Number(loan.repaymentRate || 0) / 12;
        }
      }
      if (repaymentMode === "interest-only" && termMonths && activeMonthIndex >= termMonths) regularRepayment = openingBalance;
      regularRepayment = Math.min(openingBalance, Math.max(0, regularRepayment));
      const configuredExtra = extraRepayments.filter((entry) => Number(entry.monthIndex || 0) === monthIndex).reduce((total, entry) => total + Number(entry.amount || 0), 0);
      const extraRepayment = Math.min(Math.max(0, openingBalance - regularRepayment), Math.max(0, configuredExtra));
      const repayment = regularRepayment + extraRepayment;
      if (repaymentMode !== "annuity" || activeMonthIndex <= repaymentFreeMonths) scheduledPayment = interest + regularRepayment;
      const payment = Math.min(openingBalance + interest, scheduledPayment + extraRepayment);
      const interestPaid = Math.min(interest, Math.max(0, payment - extraRepayment));
      balance = Math.max(0, openingBalance - repayment + uncoveredInterest);
      schedule.push({
        monthIndex,
        calendarYear: calendarMonth.year,
        calendarMonth: calendarMonth.monthIndex + 1,
        contractActive,
        openingBalance: roundMoney(openingBalance),
        interest: roundMoney(interest),
        interestPaid: roundMoney(interestPaid),
        uncoveredInterest: roundMoney(uncoveredInterest),
        regularRepayment: roundMoney(regularRepayment),
        extraRepayment: roundMoney(extraRepayment),
        repayment: roundMoney(repayment),
        payment: roundMoney(payment),
        closingBalance: roundMoney(balance)
      });
    }

    return {
      loanId: loan.id,
      repaymentMode,
      schedule,
      totalInterest: roundMoney(sum(schedule.map((entry) => entry.interest))),
      totalRepayment: roundMoney(sum(schedule.map((entry) => entry.repayment))),
      closingBalance: roundMoney(balance),
      paidOffMonth: schedule.find((entry) => entry.closingBalance <= 0)?.monthIndex || null
    };
  });
}

function monthlyRate(annualRate, policy = "nominal-monthly") {
  const rate = Number(annualRate || 0);
  if (policy === "effective-monthly") return Math.pow(1 + rate, 1 / 12) - 1;
  return rate / 12;
}

function withdrawalPayment(capital, years, annualRate) {
  const periods = Math.max(1, Math.round(Number(years || 1) * 12));
  const principal = Math.max(0, Number(capital || 0));
  const rate = monthlyRate(annualRate, "effective-monthly");
  if (!rate) return principal / periods;
  return principal * rate / (1 - Math.pow(1 + rate, -periods)) / (1 + rate);
}

function presentValueOfPayments(payments, annualRate) {
  const rate = monthlyRate(annualRate, "effective-monthly");
  return payments.reduce((total, payment, monthIndex) => total + Math.max(0, Number(payment || 0)) / Math.pow(1 + rate, monthIndex), 0);
}

function accumulationSolution(capitalGap, months, annualRate, policy) {
  const gap = Math.max(0, Number(capitalGap || 0));
  const periods = Math.max(0, Math.round(Number(months || 0)));
  const rate = monthlyRate(annualRate, policy === "effective-monthly" ? "effective-monthly" : "nominal-monthly");
  const growthFactor = periods ? Math.pow(1 + rate, periods) : 1;
  const monthlyFactor = periods ? (rate ? (growthFactor - 1) / rate : periods) : 0;
  return {
    growthFactor,
    monthlyFactor,
    oneTimeNow: growthFactor ? gap / growthFactor : gap,
    monthly: monthlyFactor ? gap / monthlyFactor : null
  };
}

function categorySnapshot(baseCategories, freshMoneyCategories) {
  const types = new Set([...Object.keys(baseCategories), ...Object.keys(freshMoneyCategories)]);
  return Object.fromEntries([...types].map((type) => [type, roundMoney(Number(baseCategories[type] || 0) + Number(freshMoneyCategories[type] || 0))]));
}

function categorySum(categories, types) {
  return sum(types.map((type) => Number(categories[type] || 0)));
}

function deductFromCategories(baseCategories, freshMoneyCategories, types, requestedAmount) {
  let remaining = Math.max(0, Number(requestedAmount || 0));
  for (const type of types) {
    const freshAvailable = Math.max(0, Number(freshMoneyCategories[type] || 0));
    const freshDeduction = Math.min(freshAvailable, remaining);
    freshMoneyCategories[type] = freshAvailable - freshDeduction;
    remaining -= freshDeduction;
    if (remaining <= 0) break;

    const baseAvailable = Math.max(0, Number(baseCategories[type] || 0));
    const baseDeduction = Math.min(baseAvailable, remaining);
    baseCategories[type] = baseAvailable - baseDeduction;
    remaining -= baseDeduction;
    if (remaining <= 0) break;
  }
  return roundMoney(Math.max(0, Number(requestedAmount || 0) - remaining));
}

function ageAtMonth(plan, calendarMonth) {
  const birthDate = String(plan.customer?.birthDate || "");
  const match = birthDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const birthYear = Number(match[1]);
  const birthMonthIndex = Number(match[2]) - 1;
  return Math.max(0, monthOffsetBetween({ year: birthYear, monthIndex: birthMonthIndex }, calendarMonth) / 12);
}

function dateForAge(plan, age) {
  const birthDate = String(plan.customer?.birthDate || "");
  const match = birthDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match || !Number.isFinite(Number(age))) return null;
  const wholeMonths = Math.max(0, Math.round(Number(age) * 12));
  return forecastMonth({ year: Number(match[1]), monthIndex: Number(match[2]) - 1 }, wholeMonths);
}

function pensionProjection(plan, settings) {
  const pensionSettings = settings.pensionSettings || {};
  const start = projectionStart(plan);
  const currentAge = ageAtMonth(plan, start);
  const entryAge = Math.max(0, Number(pensionSettings.entryAge || 67));
  const pensionEndDates = (plan.assets || []).filter((asset) => asset.type === "pension" && asset.endDate).map((asset) => String(asset.endDate)).sort();
  const configuredEntryDate = pensionSettings.entryDate || pensionEndDates[0] || "";
  const entryDate = configuredEntryDate ? parseMonthDate(configuredEntryDate, new Date(Date.UTC(start.year, start.monthIndex, 1))) : dateForAge(plan, entryAge);
  const entryMonth = entryDate ? Math.max(0, monthOffsetBetween(start, entryDate)) : currentAge == null ? null : Math.max(0, Math.round((entryAge - currentAge) * 12));
  const resolvedEntryAge = entryDate && ageAtMonth(plan, entryDate) != null ? ageAtMonth(plan, entryDate) : entryAge;
  return {
    projectionStart: start,
    projectionStartDate: start.iso,
    currentAge: currentAge == null ? null : roundMoney(currentAge),
    entryAge: roundMoney(resolvedEntryAge),
    entryDate: entryDate ? `${entryDate.year}-${String(entryDate.monthIndex + 1).padStart(2, "0")}-01` : "",
    entryMonth,
    monthlyIncome: Math.max(0, Number(pensionSettings.monthlyIncome || 0)),
    fixedIncome: Math.max(0, Number(pensionSettings.fixedIncome || 0)),
    monthlyContribution: Math.max(0, Number(pensionSettings.monthlyContribution || 0)),
    mode: pensionSettings.mode === "entnahme" ? "entnahme" : "rente",
    yieldRate: Number(pensionSettings.yieldRate || 0)
  };
}

function financialFreedomProjection(plan, settings, pension) {
  const start = pension.projectionStart;
  const configuredDate = settings.financialFreedomDate ? parseMonthDate(settings.financialFreedomDate, new Date(Date.UTC(start.year, start.monthIndex, 1))) : null;
  const configuredAge = settings.financialFreedomAge == null ? NaN : Number(settings.financialFreedomAge);
  const ageDate = Number.isFinite(configuredAge) ? dateForAge(plan, configuredAge) : null;
  const forecastYear = Number(settings.forecastYear);
  const forecastDate = Number.isFinite(forecastYear) && forecastYear > 1900 ? { year: Math.trunc(forecastYear), monthIndex: Math.min(11, Math.max(0, Math.trunc(Number(settings.fidMonth || 0)))) } : start;
  const target = configuredDate || ageDate || forecastDate;
  const month = Math.max(0, monthOffsetBetween(start, target));
  const age = ageAtMonth(plan, target);
  return {
    month,
    age: age == null ? Number.isFinite(configuredAge) ? configuredAge : null : roundMoney(age),
    date: `${target.year}-${String(target.monthIndex + 1).padStart(2, "0")}-01`,
    year: target.year,
    monthIndex: target.monthIndex
  };
}

function assetCashflowAtMonth(asset, monthOffset, start, ignoreExpiry) {
  const calendarMonth = forecastMonth(start, monthOffset);
  const monthNumber = String(calendarMonth.monthIndex + 1).padStart(2, "0");
  const monthStart = `${calendarMonth.year}-${monthNumber}-01`;
  const monthEnd = `${calendarMonth.year}-${monthNumber}-${String(new Date(Date.UTC(calendarMonth.year, calendarMonth.monthIndex + 1, 0)).getUTCDate()).padStart(2, "0")}`;
  if (asset.startDate && asset.startDate > monthStart) return 0;
  const endDate = asset.endDate || asset.cashflowEndDate || asset.pensionEndDate;
  if (!ignoreExpiry && endDate && endDate < monthEnd) return 0;
  if (asset.type === "property" && asset.cashflowMode === "calculated") {
    const grossRent = Number(asset.monthlyGrossRent || asset.rent || 0);
    const operatingCosts = sum([
      asset.operatingCosts,
      asset.houseMoney,
      asset.managementCosts,
      asset.maintenanceReserve,
      asset.vacancyReserve,
      asset.propertyTaxMonthly,
      asset.otherPropertyCosts
    ]);
    return grossRent - operatingCosts;
  }
  return Number(asset.monthlyCashflow || 0);
}

function normalizedLabel(value) {
  return String(value || "").trim().toLocaleLowerCase("de-DE").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

function assetContributionAtMonth(plan, asset, calendarMonth) {
  if (!contractIsActiveDuringMonth(asset, calendarMonth.year, calendarMonth.monthIndex)) return 0;
  if (asset.monthlyContribution != null && asset.monthlyContribution !== "") return Math.max(0, Number(asset.monthlyContribution || 0));
  const label = normalizedLabel(asset.label);
  return sum((plan.incomeExpense?.lines || []).filter((line) => line.kind === "savings" && (line.assetId === asset.id || (label && normalizedLabel(line.label) === label))).map((line) => monthlyAmount(line, calendarMonth.monthIndex)));
}

export function calculateForecast(plan, balance, cashflow) {
  const settings = plan.forecastSettings || {};
  const withdrawalYears = Math.max(1, Number(settings.withdrawalYears || 1));
  const withdrawalMode = settings.withdrawalMode === "desired-budget" ? "desired-budget" : "automatic";
  const configuredDesiredMonthlyBudget = Math.max(0, Number(settings.desiredMonthlyBudget || 0));
  const protectedLiquidityReserve = Math.max(0, Number(settings.protectedLiquidityReserve || 0));
  const years = Math.min(70, Math.max(withdrawalYears, Number(settings.tableYears || withdrawalYears), 1));
  const months = Math.round(years * 12);
  const freshMoney = settings.freshMoney || {};
  const annualReturns = settings.annualReturns || {};
  const returnCalculationPolicy = ["effective-monthly", "nominal-monthly"].includes(settings.returnCalculationPolicy) ? settings.returnCalculationPolicy : "annual-base-monthly";
  const withdrawalInterestRate = Number(settings.withdrawalInterestRate || 0);
  const withdrawalMonthlyRate = monthlyRate(withdrawalInterestRate, "effective-monthly");
  const freezeDisplayAfterFreedom = settings.freezeDisplayAfterFreedom !== false;
  const pension = pensionProjection(plan, settings);
  const freedom = financialFreedomProjection(plan, settings, pension);
  const configuredFreedomAge = freedom.age;
  const phaseHorizonAge = Math.min(100, Math.max(Number(settings.phaseHorizonAge || 90), Number(pension.entryAge || 67), Number(configuredFreedomAge || 0)));
  const requestedFreedomMonth = freedom.month;
  const withdrawalMonths = Math.max(1, Math.round(withdrawalYears * 12));
  const withdrawalEndMonth = requestedFreedomMonth + withdrawalMonths - 1;
  const phaseYears = Math.max(years, pension.currentAge == null ? 54 : phaseHorizonAge - pension.currentAge);
  const phaseMonths = Math.max(months, Math.round(phaseYears * 12), withdrawalEndMonth);
  const excludedAssetTypes = settings.includeProperties === false ? new Set(["property", "participation"]) : new Set();
  const forecastAssets = (plan.assets || []).filter((asset) => asset.isForecastRelevant !== false && !excludedAssetTypes.has(asset.type));
  const baseCategories = {};
  const weightedReturns = {};
  for (const asset of forecastAssets) {
    baseCategories[asset.type] = (baseCategories[asset.type] || 0) + Number(asset.currentValue || 0);
    const hasClassReturn = Object.prototype.hasOwnProperty.call(annualReturns, asset.type);
    const configuredAssetReturn = asset.useIndividualYield === true
      ? Number(asset.annualYield || 0)
      : hasClassReturn
        ? Number(annualReturns[asset.type] || 0)
        : asset.type === "pension" && Number(pension.yieldRate || 0) !== 0
          ? Number(pension.yieldRate)
          : Number(asset.annualYield || 0);
    weightedReturns[asset.type] = (weightedReturns[asset.type] || 0) + Number(asset.currentValue || 0) * configuredAssetReturn;
  }
  const oneTimeFreshMoney = Number(freshMoney.oneTime || 0);
  const configuredOneTime = freshMoney.byType?.oneTime || {};
  const configuredMonthly = freshMoney.byType?.monthly || {};
  const oneTimeEntries = Object.entries(configuredOneTime).filter(([, value]) => Number(value || 0) > 0);
  const monthlyEntries = Object.entries(configuredMonthly).filter(([, value]) => Number(value || 0) > 0);
  const oneTimeByType = Object.fromEntries(oneTimeEntries.length ? oneTimeEntries : [[freshMoney.targetType || "liquidity", oneTimeFreshMoney]]);
  const freshMoneyCategories = Object.fromEntries(Object.entries(oneTimeByType).map(([type, value]) => [type, Number(value || 0)]));
  const categoryTypes = new Set([...Object.keys(baseCategories), ...Object.keys(freshMoneyCategories), ...Object.keys(annualReturns)]);
  const categoryRates = Object.fromEntries([...categoryTypes].map((type) => {
    const baseValue = Number(baseCategories[type] || 0);
    return [type, baseValue ? Number(weightedReturns[type] || 0) / baseValue : Number(annualReturns[type] || 0)];
  }));
  const baseReturnAnchors = { ...baseCategories };
  const freshReturnAnchors = { ...freshMoneyCategories };
  let baseContributionsSinceAnchor = {};
  let freshContributionsSinceAnchor = {};
  let debt = Math.abs(balance.liabilities);
  const loanSchedules = calculateLoanSchedule(plan, phaseMonths + 1);
  const monthlyRows = [];
  let accumulatedPensionContributions = Number(baseCategories.pension || 0);

  const configuredCapitalTypes = Array.isArray(settings.capitalSelection?.types) ? settings.capitalSelection.types.filter(Boolean) : [];
  const capitalTypes = configuredCapitalTypes.length ? [...configuredCapitalTypes] : ["liquidity", "security", "preciousMetal"];
  if (pension.mode === "entnahme" && !capitalTypes.includes("pension")) capitalTypes.push("pension");
  const startCategories = categorySnapshot(baseCategories, freshMoneyCategories);
  const baseCategoriesAtStart = categorySnapshot(baseCategories, {});
  const freshMoneyAtStart = categorySnapshot({}, freshMoneyCategories);
  const availableCapital = categorySum(startCategories, capitalTypes);
  const freedomMonth = requestedFreedomMonth;
  let capitalAtFreedom = null;
  let categoriesAtFreedom = null;
  let displayBaseAtFreedom = null;
  let displayFreshAtFreedom = null;
  let displayBaseAnchorsAtFreedom = null;
  let displayFreshAnchorsAtFreedom = null;
  let displayBaseContributionsAtFreedom = null;
  let displayFreshContributionsAtFreedom = null;
  let displayPensionContributionsAtFreedom = null;
  let frozenDisplayBase = null;
  let frozenDisplayFresh = null;
  let frozenDisplayPensionContributions = null;
  let monthlyWithdrawalExact = 0;
  let monthlyWithdrawal = 0;
  let withdrawalPlanBalance = 0;
  const startNetWorth = roundMoney(sum(Object.values(startCategories)) - debt);
  const propertyAssets = forecastAssets.filter((asset) => asset.type === "property");
  const propertyById = new Map(propertyAssets.map((asset) => [asset.id, asset]));
  const linkedPropertyLoanIds = new Set((plan.liabilities || []).filter((loan) => {
    const property = propertyById.get(loan.propertyId);
    return property && ["manual", "calculated"].includes(property.cashflowMode);
  }).map((loan) => loan.id));

  const propertyCashflowForMonth = (monthIndex) => propertyAssets.reduce((total, asset) => {
    const operatingOrManualCashflow = assetCashflowAtMonth(asset, monthIndex, pension.projectionStart, settings.ignoreRentExpiry === true);
    const linkedDebtService = loanSchedules.reduce((loanTotal, schedule) => {
      const loan = (plan.liabilities || []).find((entry) => entry.id === schedule.loanId);
      return loan?.propertyId === asset.id ? loanTotal + Number(schedule.schedule[monthIndex]?.payment || 0) : loanTotal;
    }, 0);
    return total + (asset.cashflowMode === "calculated" ? operatingOrManualCashflow - linkedDebtService : operatingOrManualCashflow);
  }, 0);

  const buildFrozenDisplaySnapshot = (calendarMonth, monthIndex) => {
    const nextBase = { ...(displayBaseAtFreedom || {}) };
    const nextFresh = { ...(displayFreshAtFreedom || {}) };
    const nextBaseAnchors = { ...(displayBaseAnchorsAtFreedom || {}) };
    const nextFreshAnchors = { ...(displayFreshAnchorsAtFreedom || {}) };
    const nextBaseContributions = { ...(displayBaseContributionsAtFreedom || {}) };
    const nextFreshContributions = { ...(displayFreshContributionsAtFreedom || {}) };
    let nextPensionContributions = Number(displayPensionContributionsAtFreedom || 0);
    if (returnCalculationPolicy === "annual-base-monthly" && (monthIndex - 1) % 12 === 0) {
      Object.assign(nextBaseAnchors, nextBase);
      Object.assign(nextFreshAnchors, nextFresh);
      Object.keys(nextBaseContributions).forEach((type) => { nextBaseContributions[type] = 0; });
      Object.keys(nextFreshContributions).forEach((type) => { nextFreshContributions[type] = 0; });
    }
    if (returnCalculationPolicy !== "annual-base-monthly") {
      for (const [type, value] of Object.entries(nextBase)) {
        const rate = categoryRates[type] ?? annualReturns[type] ?? 0;
        nextBase[type] = value * (1 + monthlyRate(rate, returnCalculationPolicy));
      }
      for (const [type, value] of Object.entries(nextFresh)) {
        const rate = categoryRates[type] ?? annualReturns[type] ?? 0;
        nextFresh[type] = value * (1 + monthlyRate(rate, returnCalculationPolicy));
      }
    }
    for (const asset of forecastAssets) {
      const contribution = assetContributionAtMonth(plan, asset, calendarMonth);
      if (contribution <= 0) continue;
      nextBase[asset.type] = (nextBase[asset.type] || 0) + contribution;
      nextBaseContributions[asset.type] = (nextBaseContributions[asset.type] || 0) + contribution;
      if (asset.type === "pension") nextPensionContributions += contribution;
    }
    if (pension.monthlyContribution > 0) {
      nextBase.pension = (nextBase.pension || 0) + pension.monthlyContribution;
      nextBaseContributions.pension = (nextBaseContributions.pension || 0) + pension.monthlyContribution;
      nextPensionContributions += pension.monthlyContribution;
    }
    if (monthlyEntries.length) monthlyEntries.forEach(([type, value]) => {
      nextFresh[type] = (nextFresh[type] || 0) + Number(value);
      nextFreshContributions[type] = (nextFreshContributions[type] || 0) + Number(value);
    });
    else if (Number(freshMoney.monthly || 0) > 0) {
      const targetType = freshMoney.targetType || "liquidity";
      nextFresh[targetType] = (nextFresh[targetType] || 0) + Number(freshMoney.monthly);
      nextFreshContributions[targetType] = (nextFreshContributions[targetType] || 0) + Number(freshMoney.monthly);
    }
    if (returnCalculationPolicy === "annual-base-monthly") {
      for (const [type, value] of Object.entries(nextBase)) {
        const rate = categoryRates[type] ?? annualReturns[type] ?? 0;
        const interestBase = Number(nextBaseAnchors[type] || 0) + Number(nextBaseContributions[type] || 0);
        nextBase[type] = value + interestBase * Number(rate || 0) / 12;
      }
      for (const [type, value] of Object.entries(nextFresh)) {
        const rate = categoryRates[type] ?? annualReturns[type] ?? 0;
        const interestBase = Number(nextFreshAnchors[type] || 0) + Number(nextFreshContributions[type] || 0);
        nextFresh[type] = value + interestBase * Number(rate || 0) / 12;
      }
    }
    return { base: nextBase, fresh: nextFresh, pensionContributions: nextPensionContributions };
  };

  for (let monthIndex = 0; monthIndex <= phaseMonths; monthIndex += 1) {
    const calendarMonth = forecastMonth(pension.projectionStart, monthIndex);
    const recurringContributionsByType = {};
    if (monthIndex > 0) {
      if (returnCalculationPolicy === "annual-base-monthly" && (monthIndex - 1) % 12 === 0) {
        Object.assign(baseReturnAnchors, baseCategories);
        Object.assign(freshReturnAnchors, freshMoneyCategories);
        baseContributionsSinceAnchor = {};
        freshContributionsSinceAnchor = {};
      }
      if (returnCalculationPolicy !== "annual-base-monthly") {
        for (const [type, value] of Object.entries(baseCategories)) {
          const rate = categoryRates[type] ?? annualReturns[type] ?? 0;
          baseCategories[type] = value * (1 + monthlyRate(rate, returnCalculationPolicy));
        }
        for (const [type, value] of Object.entries(freshMoneyCategories)) {
          const rate = categoryRates[type] ?? annualReturns[type] ?? 0;
          freshMoneyCategories[type] = value * (1 + monthlyRate(rate, returnCalculationPolicy));
        }
      }
      for (const asset of forecastAssets) {
        const contribution = assetContributionAtMonth(plan, asset, calendarMonth);
        if (contribution <= 0) continue;
        baseCategories[asset.type] = (baseCategories[asset.type] || 0) + contribution;
        baseContributionsSinceAnchor[asset.type] = (baseContributionsSinceAnchor[asset.type] || 0) + contribution;
        recurringContributionsByType[asset.type] = (recurringContributionsByType[asset.type] || 0) + contribution;
        if (asset.type === "pension") accumulatedPensionContributions += contribution;
      }
      if (pension.monthlyContribution > 0) {
        baseCategories.pension = (baseCategories.pension || 0) + pension.monthlyContribution;
        baseContributionsSinceAnchor.pension = (baseContributionsSinceAnchor.pension || 0) + pension.monthlyContribution;
        recurringContributionsByType.pension = (recurringContributionsByType.pension || 0) + pension.monthlyContribution;
        accumulatedPensionContributions += pension.monthlyContribution;
      }
      if (monthlyEntries.length) monthlyEntries.forEach(([type, value]) => {
        freshMoneyCategories[type] = (freshMoneyCategories[type] || 0) + Number(value);
        freshContributionsSinceAnchor[type] = (freshContributionsSinceAnchor[type] || 0) + Number(value);
      });
      else if (Number(freshMoney.monthly || 0) > 0) {
        const targetType = freshMoney.targetType || "liquidity";
        freshMoneyCategories[targetType] = (freshMoneyCategories[targetType] || 0) + Number(freshMoney.monthly);
        freshContributionsSinceAnchor[targetType] = (freshContributionsSinceAnchor[targetType] || 0) + Number(freshMoney.monthly);
      }
      if (returnCalculationPolicy === "annual-base-monthly") {
        for (const [type, value] of Object.entries(baseCategories)) {
          const rate = categoryRates[type] ?? annualReturns[type] ?? 0;
          const interestBase = Number(baseReturnAnchors[type] || 0) + Number(baseContributionsSinceAnchor[type] || 0);
          baseCategories[type] = value + interestBase * Number(rate || 0) / 12;
        }
        for (const [type, value] of Object.entries(freshMoneyCategories)) {
          const rate = categoryRates[type] ?? annualReturns[type] ?? 0;
          const interestBase = Number(freshReturnAnchors[type] || 0) + Number(freshContributionsSinceAnchor[type] || 0);
          freshMoneyCategories[type] = value + interestBase * Number(rate || 0) / 12;
        }
      }
      debt = roundMoney(sum(loanSchedules.map((entry) => entry.schedule[monthIndex - 1]?.closingBalance || 0)));
    }

    if (monthIndex === freedomMonth) {
      categoriesAtFreedom = categorySnapshot(baseCategories, freshMoneyCategories);
      capitalAtFreedom = categorySum(categoriesAtFreedom, capitalTypes);
      monthlyWithdrawalExact = withdrawalPayment(capitalAtFreedom, withdrawalYears, withdrawalInterestRate);
      monthlyWithdrawal = roundMoney(monthlyWithdrawalExact);
      withdrawalPlanBalance = capitalAtFreedom;
      displayBaseAtFreedom = { ...baseCategories };
      displayFreshAtFreedom = { ...freshMoneyCategories };
      displayBaseAnchorsAtFreedom = { ...baseReturnAnchors };
      displayFreshAnchorsAtFreedom = { ...freshReturnAnchors };
      displayBaseContributionsAtFreedom = { ...baseContributionsSinceAnchor };
      displayFreshContributionsAtFreedom = { ...freshContributionsSinceAnchor };
      displayPensionContributionsAtFreedom = accumulatedPensionContributions;
    } else if (monthIndex > freedomMonth && monthIndex <= freedomMonth + withdrawalMonths) {
      withdrawalPlanBalance = Math.max(0, (withdrawalPlanBalance - monthlyWithdrawalExact) * (1 + withdrawalMonthlyRate));
      if (withdrawalPlanBalance < 0.01) withdrawalPlanBalance = 0;
    } else if (monthIndex > freedomMonth + withdrawalMonths) {
      withdrawalPlanBalance = 0;
    }

    const freshMoneyTarget = freshMoney.targetType || "liquidity";
    const freshMoneyByType = {};
    if (monthlyEntries.length) monthlyEntries.forEach(([type, value]) => { freshMoneyByType[type] = roundMoney(Number(value)); });
    else if (Number(freshMoney.monthly || 0) > 0) freshMoneyByType[freshMoneyTarget] = roundMoney(Number(freshMoney.monthly));

    const loanPayment = loanSchedules.reduce((total, entry) => total + Number(entry.schedule[monthIndex]?.payment || 0), 0);
    const nonPropertyLoanPayment = loanSchedules.reduce((total, entry) => linkedPropertyLoanIds.has(entry.loanId) ? total : total + Number(entry.schedule[monthIndex]?.payment || 0), 0);
    const loanInterest = loanSchedules.reduce((total, entry) => total + Number(entry.schedule[monthIndex]?.interest || 0), 0);
    const loanRepayment = loanSchedules.reduce((total, entry) => total + Number(entry.schedule[monthIndex]?.repayment || 0), 0);
    const monthCashflow = cashflow.monthly[calendarMonth.monthIndex] || {};
    const futurePensionIncome = pension.mode === "rente" && pension.entryMonth != null && monthIndex >= pension.entryMonth ? pension.monthlyIncome + pension.fixedIncome : 0;
    const propertyCashflow = propertyCashflowForMonth(monthIndex);
    const participationCashflow = sum(forecastAssets.filter((asset) => asset.type === "participation").map((asset) => assetCashflowAtMonth(asset, monthIndex, pension.projectionStart, settings.ignoreRentExpiry === true)));
    const otherPassiveAssetCashflow = sum(forecastAssets.filter((asset) => !["property", "participation"].includes(asset.type)).map((asset) => assetCashflowAtMonth(asset, monthIndex, pension.projectionStart, settings.ignoreRentExpiry === true)));
    const activePassiveCashflow = participationCashflow + otherPassiveAssetCashflow;
    const householdPassiveIncome = Number(monthCashflow.passiveIncome || 0);
    const manualPrivateExpense = Number((monthCashflow.manualPrivateExpense ?? monthCashflow.privateExpense) || 0);
    const insuranceExpense = monthlyInsurancePremium(plan, calendarMonth.monthIndex, calendarMonth.year);
    const savingsExpense = Number(monthCashflow.savings || 0);
    const privateExpense = manualPrivateExpense + insuranceExpense + savingsExpense;
    const objectExpense = Number(monthCashflow.objectExpense || 0);
    const businessExpense = Number(monthCashflow.businessExpense || 0);
    const taxReserve = Number(monthCashflow.taxReserve || 0);
    const retirementMonth = pension.entryMonth == null ? Number.POSITIVE_INFINITY : Math.max(1, pension.entryMonth);
    const phase = monthIndex >= retirementMonth ? "retirement" : monthIndex < freedomMonth ? "accumulation" : "withdrawal";
    const plannedWithdrawal = monthIndex >= freedomMonth && monthIndex <= withdrawalEndMonth ? monthlyWithdrawalExact : 0;
    const withdrawalApplied = deductFromCategories(baseCategories, freshMoneyCategories, capitalTypes, plannedWithdrawal);
    const withdrawalShortfall = Math.max(0, plannedWithdrawal - withdrawalApplied);
    const scenarioCashflow = withdrawalApplied
      + propertyCashflow
      + activePassiveCashflow
      + householdPassiveIncome
      + Number(monthCashflow.pensionIncome || 0)
      + futurePensionIncome
      - privateExpense
      - objectExpense
      - businessExpense
      - taxReserve
      - nonPropertyLoanPayment;
    const withdrawalCategories = categorySnapshot(baseCategories, freshMoneyCategories);
    const withdrawalTotalAssets = sum(Object.values(withdrawalCategories));
    const withdrawalCapitalRemaining = roundMoney(categorySum(withdrawalCategories, capitalTypes));
    let displayBaseCategories = baseCategories;
    let displayFreshCategories = freshMoneyCategories;
    let displayPensionContributions = accumulatedPensionContributions;
    if (freezeDisplayAfterFreedom && monthIndex === freedomMonth && displayBaseAtFreedom && displayFreshAtFreedom) {
      displayBaseCategories = displayBaseAtFreedom;
      displayFreshCategories = displayFreshAtFreedom;
      displayPensionContributions = displayPensionContributionsAtFreedom;
    } else if (freezeDisplayAfterFreedom && monthIndex > freedomMonth && displayBaseAtFreedom && displayFreshAtFreedom) {
      if (!frozenDisplayBase || !frozenDisplayFresh) {
        const frozenSnapshot = buildFrozenDisplaySnapshot(calendarMonth, monthIndex);
        frozenDisplayBase = frozenSnapshot.base;
        frozenDisplayFresh = frozenSnapshot.fresh;
        frozenDisplayPensionContributions = frozenSnapshot.pensionContributions;
      }
      displayBaseCategories = frozenDisplayBase;
      displayFreshCategories = frozenDisplayFresh;
      displayPensionContributions = frozenDisplayPensionContributions;
    }
    const combinedCategories = categorySnapshot(displayBaseCategories, displayFreshCategories);
    const totalAssets = sum(Object.values(combinedCategories));
    const netWorth = roundMoney(totalAssets - debt);
    const availableCapitalRemaining = roundMoney(categorySum(combinedCategories, capitalTypes));
    const displayedMonthlyWithdrawal = roundMoney(withdrawalPayment(availableCapitalRemaining, withdrawalYears, withdrawalInterestRate));
    const requiredMonthlyIncome = privateExpense + objectExpense + businessExpense + taxReserve + nonPropertyLoanPayment;
    const independentMonthlyIncome = propertyCashflow + activePassiveCashflow + householdPassiveIncome + Number(monthCashflow.pensionIncome || 0) + futurePensionIncome;
    const flags = [];
    const flagDetails = [];
    if (scenarioCashflow < 0) {
      flags.push("red");
      flagDetails.push({ id: `cashflow-${monthIndex}`, category: "cashflow", severity: "warning", colorToken: "red", value: roundMoney(scenarioCashflow), label: "Monatlicher Fehlbetrag", ruleId: "forecast.cashflow.negative", policyVersion: CALCULATION_POLICY_VERSION });
    } else {
      flags.push("blue");
      flagDetails.push({ id: `cashflow-${monthIndex}`, category: "cashflow", severity: "info", colorToken: "blue", value: roundMoney(scenarioCashflow), label: "Monatlicher Überschuss", ruleId: "forecast.cashflow.nonnegative", policyVersion: CALCULATION_POLICY_VERSION });
    }
    if (withdrawalShortfall > 0.01) {
      flags.push("red-capital");
      flagDetails.push({ id: `capital-${monthIndex}`, category: "asset", severity: "critical", colorToken: "red", value: roundMoney(withdrawalApplied), label: "Entnahme nicht vollständig gedeckt", ruleId: "forecast.withdrawal.insufficient-capital", policyVersion: CALCULATION_POLICY_VERSION });
    }
    if (withdrawalInterestRate > 0 && monthIndex % 12 === 0) flags.push("blue-interest");
    monthlyRows.push({
      monthIndex,
      calendarYear: calendarMonth.year,
      calendarMonth: calendarMonth.monthIndex + 1,
      phase,
      totalAssets: roundMoney(totalAssets),
      liabilities: roundMoney(-debt),
      netWorth,
      cashflow: roundMoney(scenarioCashflow),
      activePassiveCashflow: roundMoney(activePassiveCashflow),
      participationCashflow: roundMoney(participationCashflow),
      passiveIncome: roundMoney(householdPassiveIncome + otherPassiveAssetCashflow),
      existingPensionIncome: roundMoney(Number(monthCashflow.pensionIncome || 0)),
      futurePensionIncome: roundMoney(futurePensionIncome),
      pensionIncome: roundMoney(Number(monthCashflow.pensionIncome || 0) + futurePensionIncome),
      pensionContributions: roundMoney(displayPensionContributions),
      withdrawalPensionContributions: roundMoney(accumulatedPensionContributions),
      privateExpense: roundMoney(privateExpense),
      insuranceExpense: roundMoney(insuranceExpense),
      savingsExpense: roundMoney(savingsExpense),
      objectExpense: roundMoney(objectExpense),
      businessExpense: roundMoney(businessExpense),
      taxReserve: roundMoney(taxReserve),
      flags,
      flagDetails,
      liquidity: roundMoney(combinedCategories.liquidity || 0),
      property: roundMoney(combinedCategories.property || 0),
      monthlyWithdrawal: displayedMonthlyWithdrawal,
      plannedWithdrawal: roundMoney(plannedWithdrawal),
      withdrawalApplied: roundMoney(withdrawalApplied),
      withdrawalShortfall: roundMoney(withdrawalShortfall),
      availableCapitalRemaining,
      withdrawableCapital: availableCapitalRemaining,
      withdrawalCapitalRemaining,
      withdrawalPlanBalance: roundMoney(withdrawalPlanBalance),
      withdrawalNetWorth: roundMoney(withdrawalTotalAssets - debt),
      requiredMonthlyIncome: roundMoney(requiredMonthlyIncome),
      independentMonthlyIncome: roundMoney(independentMonthlyIncome),
      financialFreedomAge: configuredFreedomAge,
      propertyCashflow: roundMoney(propertyCashflow),
      interest: roundMoney(-loanInterest),
      repayment: roundMoney(-loanRepayment),
      annuity: roundMoney(-loanPayment),
      freshMoney: roundMoney(monthIndex === 0 ? 0 : monthlyEntries.length ? sum(monthlyEntries.map(([, value]) => value)) : Number(freshMoney.monthly || 0)),
      regularContribution: roundMoney(sum(Object.values(recurringContributionsByType))),
      regularContributionsByType: Object.fromEntries(Object.entries(recurringContributionsByType).map(([type, value]) => [type, roundMoney(value)])),
      categoryValues: Object.fromEntries(Object.entries(displayBaseCategories).map(([type, value]) => [type, roundMoney(value)])),
      freshMoneyByType: Object.fromEntries(Object.entries(displayFreshCategories).map(([type, value]) => [type, roundMoney(value)])),
      freshMoneyOneTime: monthIndex === 0 ? roundMoney(sum(Object.values(oneTimeByType))) : 0
    });
  }

  const visibleMonthlyRows = monthlyRows.slice(0, months + 1);
  const visibleEndRow = visibleMonthlyRows.at(-1);
  const categoriesAtEnd = visibleEndRow ? categorySnapshot(visibleEndRow.categoryValues, visibleEndRow.freshMoneyByType) : startCategories;
  if (capitalAtFreedom == null) {
    const fallbackCategories = monthlyRows.at(-1) ? categorySnapshot(monthlyRows.at(-1).categoryValues, monthlyRows.at(-1).freshMoneyByType) : startCategories;
    categoriesAtFreedom = fallbackCategories;
    capitalAtFreedom = categorySum(fallbackCategories, capitalTypes);
    monthlyWithdrawalExact = withdrawalPayment(capitalAtFreedom, withdrawalYears, withdrawalInterestRate);
    monthlyWithdrawal = roundMoney(monthlyWithdrawalExact);
  }
  const goalCapitalAtFreedom = Math.max(0, Number(capitalAtFreedom || 0) - protectedLiquidityReserve);
  const goalMonthlyRate = withdrawalMonthlyRate;
  let goalCapitalBalance = goalCapitalAtFreedom;
  for (const row of monthlyRows) {
    const desiredMonthlyBudget = configuredDesiredMonthlyBudget > 0 ? configuredDesiredMonthlyBudget : Number(row.requiredMonthlyIncome || 0);
    const insideWithdrawalPhase = row.monthIndex >= freedomMonth && row.monthIndex <= withdrawalEndMonth;
    row.desiredMonthlyBudget = roundMoney(desiredMonthlyBudget);
    row.desiredWithdrawal = roundMoney(insideWithdrawalPhase ? Math.max(0, desiredMonthlyBudget - Number(row.independentMonthlyIncome || 0)) : 0);
    if (row.monthIndex < freedomMonth) {
      row.goalCapitalBalance = null;
      row.goalCapitalRemaining = null;
      row.goalWithdrawalApplied = 0;
      row.goalAvailableIncome = roundMoney(row.independentMonthlyIncome || 0);
      row.goalBudgetGap = 0;
      row.goalBudgetSurplus = 0;
      continue;
    }
    if (row.monthIndex > freedomMonth) goalCapitalBalance *= 1 + goalMonthlyRate;
    const openingGoalCapital = Math.max(0, goalCapitalBalance);
    const goalWithdrawalApplied = insideWithdrawalPhase ? Math.min(openingGoalCapital, Number(row.desiredWithdrawal || 0)) : 0;
    const goalAvailableIncome = Number(row.independentMonthlyIncome || 0) + goalWithdrawalApplied;
    row.goalCapitalBalance = roundMoney(openingGoalCapital);
    row.goalWithdrawalApplied = roundMoney(goalWithdrawalApplied);
    row.goalCapitalRemaining = roundMoney(Math.max(0, openingGoalCapital - goalWithdrawalApplied));
    row.goalAvailableIncome = roundMoney(goalAvailableIncome);
    row.goalBudgetGap = roundMoney(insideWithdrawalPhase ? Math.max(0, desiredMonthlyBudget - goalAvailableIncome) : 0);
    row.goalBudgetSurplus = roundMoney(insideWithdrawalPhase ? Math.max(0, goalAvailableIncome - desiredMonthlyBudget) : 0);
    goalCapitalBalance = Math.max(0, openingGoalCapital - goalWithdrawalApplied);
  }
  const goalRows = monthlyRows.filter((row) => row.monthIndex >= freedomMonth && row.monthIndex <= withdrawalEndMonth);
  const desiredWithdrawalSchedule = goalRows.map((row) => Number(row.desiredWithdrawal || 0));
  const requiredCapitalForGoal = presentValueOfPayments(desiredWithdrawalSchedule, withdrawalInterestRate);
  let requiredGoalBalance = requiredCapitalForGoal;
  goalRows.forEach((row, index) => {
    row.requiredGoalCapital = roundMoney(Math.max(0, requiredGoalBalance));
    requiredGoalBalance = Math.max(0, (requiredGoalBalance - Number(row.desiredWithdrawal || 0)) * (1 + goalMonthlyRate));
    if (index === goalRows.length - 1 && requiredGoalBalance < 0.01) requiredGoalBalance = 0;
  });
  const freedomGoalRow = goalRows[0] || monthlyRows[freedomMonth] || monthlyRows.at(-1);
  const desiredMonthlyBudgetAtFreedom = Number(freedomGoalRow?.desiredMonthlyBudget || 0);
  const desiredWithdrawalAtFreedom = Number(freedomGoalRow?.desiredWithdrawal || 0);
  const independentIncomeForGoal = Number(freedomGoalRow?.independentMonthlyIncome || 0);
  const affordableMonthlyWithdrawal = roundMoney(withdrawalPayment(goalCapitalAtFreedom, withdrawalYears, withdrawalInterestRate));
  const sustainableMonthlyBudget = roundMoney(independentIncomeForGoal + affordableMonthlyWithdrawal);
  const goalMonthlyGap = roundMoney(Math.max(0, desiredMonthlyBudgetAtFreedom - sustainableMonthlyBudget));
  const goalMonthlySurplus = roundMoney(Math.max(0, sustainableMonthlyBudget - desiredMonthlyBudgetAtFreedom));
  const capitalGapForGoal = roundMoney(Math.max(0, requiredCapitalForGoal - goalCapitalAtFreedom));
  const capitalSurplusForGoal = roundMoney(Math.max(0, goalCapitalAtFreedom - requiredCapitalForGoal));
  const goalCoverage = requiredCapitalForGoal > 0 ? (goalCapitalAtFreedom / requiredCapitalForGoal) * 100 : 100;
  const firstGoalShortfallRow = goalRows.find((row) => Number(row.goalBudgetGap || 0) > 0.01);
  const goalDepletionRow = goalRows.find((row) => Number(row.desiredWithdrawal || 0) > 0.01 && Number(row.goalCapitalRemaining || 0) <= 0.01);
  const goalCapitalSustainable = !firstGoalShortfallRow;
  const goalStatus = goalCapitalSustainable ? "achieved" : Number(firstGoalShortfallRow?.monthIndex) === freedomMonth ? "gap" : "depleted";
  const goalUsesFutureIncome = goalStatus === "achieved"
    && goalMonthlyGap > 0.01
    && goalRows.some((row) => Number(row.independentMonthlyIncome || 0) > independentIncomeForGoal + 0.01);
  const solutionTargetType = freshMoney.targetType || capitalTypes[0] || "liquidity";
  const solutionAnnualReturn = Math.max(-0.99, Number(categoryRates[solutionTargetType] ?? annualReturns[solutionTargetType] ?? 0));
  const solution = accumulationSolution(capitalGapForGoal, freedomMonth, solutionAnnualReturn, returnCalculationPolicy);
  const currentMonthlyFreshMoney = monthlyEntries.length ? sum(monthlyEntries.map(([, value]) => Number(value || 0))) : Number(freshMoney.monthly || 0);
  const freeMonthlyCashflow = Math.max(0, Number(cashflow.averageCashflow || 0) - currentMonthlyFreshMoney);
  const additionalMonthlyNeeded = solution.monthly == null ? null : Math.max(0, solution.monthly);
  const combinationMonthly = additionalMonthlyNeeded == null ? 0 : Math.min(freeMonthlyCashflow, additionalMonthlyNeeded);
  const combinationFutureValue = combinationMonthly * Number(solution.monthlyFactor || 0);
  const combinationGapAtFreedom = Math.max(0, capitalGapForGoal - combinationFutureValue);
  const combinationOneTimeNow = Number(solution.growthFactor || 0) > 0 ? combinationGapAtFreedom / solution.growthFactor : combinationGapAtFreedom;
  const fidMonth = Math.max(0, Math.min(11, Math.trunc(Number(settings.fidMonth || 0))));
  const fidReferenceRow = monthlyRows[freedomMonth] || monthlyRows.at(-1) || monthlyRows[0];
  const selectedMonthlyWithdrawal = withdrawalMode === "desired-budget" ? roundMoney(desiredWithdrawalAtFreedom) : monthlyWithdrawal;
  const fidDefaults = [
    { id: "withdrawal", label: "Aus Vermögen", detail: "Maximal finanzierbare Entnahme", value: monthlyWithdrawal },
    { id: "propertyCashflow", label: "CF. Immobilien", detail: "Immobilienbestand nach Finanzierung", value: Number(fidReferenceRow?.propertyCashflow || 0) },
    { id: "expenses", label: "Ausgaben", detail: `Lebenshaltung ${MONTH_NAMES[fidMonth]}`, value: -Number(fidReferenceRow?.privateExpense || 0) }
  ];
  const configuredFid = Array.isArray(settings.fidComponents) ? settings.fidComponents : [];
  const fidComponents = fidDefaults.map((component) => {
    const stored = configuredFid.find((entry) => entry.id === component.id);
    return { ...component, enabled: stored?.enabled !== false, override: stored?.override == null ? null : Number(stored.override), value: stored?.override == null ? component.value : Number(stored.override) };
  });
  const fidRaw = roundMoney(fidComponents.filter((component) => component.enabled).reduce((total, component) => total + component.value, 0));
  const freedomRow = monthlyRows[freedomMonth] || monthlyRows.at(-1);
  const requiredMonthlyIncomeAtFreedom = Number(freedomRow?.requiredMonthlyIncome || 0);
  const independentIncomeAtFreedom = Number(freedomRow?.independentMonthlyIncome || 0);
  const automaticRequiredWithdrawal = Math.max(0, requiredMonthlyIncomeAtFreedom - independentIncomeAtFreedom);
  const automaticIncomeGap = Math.max(0, automaticRequiredWithdrawal - monthlyWithdrawal);
  const automaticIncomeSurplus = Math.max(0, independentIncomeAtFreedom + monthlyWithdrawal - requiredMonthlyIncomeAtFreedom);
  const automaticCoverage = requiredMonthlyIncomeAtFreedom > 0 ? ((independentIncomeAtFreedom + monthlyWithdrawal) / requiredMonthlyIncomeAtFreedom) * 100 : 100;
  const automaticFirstShortfallRow = monthlyRows.find((entry) => entry.monthIndex >= freedomMonth && entry.monthIndex <= withdrawalEndMonth && Number(entry.withdrawalShortfall || 0) > 0.01);
  const automaticDepletionRow = monthlyRows.find((entry) => entry.monthIndex >= freedomMonth && entry.monthIndex < withdrawalEndMonth && Number(entry.withdrawalCapitalRemaining || 0) <= 0.01);
  const automaticFreedomAchieved = automaticIncomeGap <= 0.01;
  const automaticCapitalSustainable = !automaticFirstShortfallRow;
  const automaticSuccessStatus = !automaticFreedomAchieved ? "gap" : !automaticCapitalSustainable ? "depleted" : "achieved";
  const desiredMode = withdrawalMode === "desired-budget";
  const requiredWithdrawalAtFreedom = desiredMode ? desiredWithdrawalAtFreedom : automaticRequiredWithdrawal;
  const incomeGapAtFreedom = desiredMode ? goalMonthlyGap : automaticIncomeGap;
  const incomeSurplusAtFreedom = desiredMode ? goalMonthlySurplus : automaticIncomeSurplus;
  const coverageAtFreedom = desiredMode ? goalCoverage : automaticCoverage;
  const freedomAchieved = desiredMode ? goalCapitalSustainable : automaticFreedomAchieved;
  const capitalSustainable = desiredMode ? goalCapitalSustainable : automaticCapitalSustainable;
  const firstShortfallRow = desiredMode ? firstGoalShortfallRow : automaticFirstShortfallRow;
  const depletionRow = desiredMode ? goalDepletionRow : automaticDepletionRow;
  const successStatus = desiredMode ? goalStatus : automaticSuccessStatus;

  return {
    years,
    phaseYears,
    withdrawalYears,
    months,
    phaseMonths,
    startNetWorth,
    monthlyWithdrawal,
    selectedMonthlyWithdrawal,
    affordableMonthlyWithdrawal,
    withdrawalMode,
    desiredMonthlyBudget: roundMoney(desiredMonthlyBudgetAtFreedom),
    desiredWithdrawalAtFreedom: roundMoney(desiredWithdrawalAtFreedom),
    sustainableMonthlyBudget,
    protectedLiquidityReserve: roundMoney(protectedLiquidityReserve),
    goalCapitalAtFreedom: roundMoney(goalCapitalAtFreedom),
    requiredCapitalForGoal: roundMoney(requiredCapitalForGoal),
    capitalGapForGoal,
    capitalSurplusForGoal,
    goalCoverage: roundMoney(goalCoverage),
    goalStatus,
    goalCapitalSustainable,
    goalUsesFutureIncome,
    constantWithdrawalGapAtFreedom: goalMonthlyGap,
    goalFirstShortfallMonth: firstGoalShortfallRow?.monthIndex ?? null,
    goalDepletionMonth: goalDepletionRow?.monthIndex ?? null,
    solution: {
      targetType: solutionTargetType,
      annualReturn: roundMoney(solutionAnnualReturn),
      currentOneTimeFreshMoney: roundMoney(sum(Object.values(oneTimeByType))),
      currentMonthlyFreshMoney: roundMoney(currentMonthlyFreshMoney),
      freeMonthlyCashflow: roundMoney(freeMonthlyCashflow),
      additionalOneTimeNeededNow: roundMoney(solution.oneTimeNow),
      additionalMonthlyNeeded: additionalMonthlyNeeded == null ? null : roundMoney(additionalMonthlyNeeded),
      combinationMonthly: roundMoney(combinationMonthly),
      combinationOneTimeNow: roundMoney(combinationOneTimeNow),
      monthlySolutionFitsCashflow: additionalMonthlyNeeded != null && additionalMonthlyNeeded <= freeMonthlyCashflow + 0.01
    },
    freedomMonth,
    withdrawalMonths,
    withdrawalEndMonth,
    financialFreedomAge: Number.isFinite(Number(configuredFreedomAge)) ? Number(configuredFreedomAge) : null,
    financialFreedomDate: freedom.date,
    projectionStartDate: pension.projectionStartDate,
    fidMonth,
    withdrawalInterestRate,
    availableCapital: roundMoney(availableCapital),
    capitalAtFreedom: roundMoney(capitalAtFreedom),
    requiredMonthlyIncomeAtFreedom: roundMoney(requiredMonthlyIncomeAtFreedom),
    independentIncomeAtFreedom: roundMoney(independentIncomeAtFreedom),
    requiredWithdrawalAtFreedom: roundMoney(requiredWithdrawalAtFreedom),
    incomeGapAtFreedom: roundMoney(incomeGapAtFreedom),
    incomeSurplusAtFreedom: roundMoney(incomeSurplusAtFreedom),
    coverageAtFreedom: roundMoney(coverageAtFreedom),
    freedomAchieved,
    capitalSustainable,
    firstShortfallMonth: firstShortfallRow?.monthIndex ?? null,
    depletionMonth: depletionRow?.monthIndex ?? null,
    depletionAge: depletionRow && pension.currentAge != null ? roundMoney(pension.currentAge + depletionRow.monthIndex / 12) : null,
    successStatus,
    automatic: {
      monthlyWithdrawal,
      requiredWithdrawalAtFreedom: roundMoney(automaticRequiredWithdrawal),
      incomeGapAtFreedom: roundMoney(automaticIncomeGap),
      incomeSurplusAtFreedom: roundMoney(automaticIncomeSurplus),
      coverageAtFreedom: roundMoney(automaticCoverage),
      freedomAchieved: automaticFreedomAchieved,
      capitalSustainable: automaticCapitalSustainable,
      firstShortfallMonth: automaticFirstShortfallRow?.monthIndex ?? null,
      depletionMonth: automaticDepletionRow?.monthIndex ?? null,
      successStatus: automaticSuccessStatus
    },
    phaseBoundaries: {
      accumulationEndMonth: Math.max(0, freedomMonth - 1),
      withdrawalStartMonth: freedomMonth,
      withdrawalEndMonth,
      retirementStartMonth: pension.entryMonth
    },
    fidRaw,
    fidComponents,
    monthly: visibleMonthlyRows,
    phaseMonthly: monthlyRows,
    returnCalculationPolicy,
    freezeDisplayAfterFreedom,
    policyVersion: CALCULATION_POLICY_VERSION,
    capitalTypes,
    baseCategoriesAtStart,
    freshMoneyAtStart,
    categoriesAtStart: startCategories,
    categoriesAtEnd,
    categoriesAtFreedom: categoriesAtFreedom || startCategories,
    categoriesAtPhaseEnd: categorySnapshot(baseCategories, freshMoneyCategories),
    pension
  };
}

export function validatePlan(plan) {
  const warnings = [];
  const warn = (code, path, message, severity = "warning") => warnings.push({ code, path, message, severity });
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) return [{ code: "invalid-plan", path: "", message: "Plan muss ein Objekt sein", severity: "error" }];
  const requireArray = (path, value) => {
    if (!Array.isArray(value)) warn("invalid-collection", path, `${path} muss eine Liste sein`, "error");
    return Array.isArray(value) ? value : [];
  };
  const validateId = (entry, path, index) => {
    if (!entry?.id) warn("missing-id", `${path}[${index}].id`, "Pflicht-ID fehlt", "error");
    else if (!SAFE_ID_PATTERN.test(String(entry.id))) warn("unsafe-id", `${path}[${index}].id`, "ID enthält unzulässige Zeichen", "error");
  };
  const validateNumber = (entry, field, path, index) => {
    if (entry[field] != null && entry[field] !== "" && !Number.isFinite(Number(entry[field]))) warn("invalid-number", `${path}[${index}].${field}`, `${field} muss eine endliche Zahl sein`, "error");
  };
  const validateDate = (entry, field, path, index) => {
    if (!entry[field]) return;
    const value = String(entry[field]);
    const parsed = new Date(`${value}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) warn("invalid-date", `${path}[${index}].${field}`, `${field} ist kein gültiges ISO-Datum`, "error");
  };
  const collections = [
    ["assets", requireArray("assets", plan.assets)],
    ["liabilities", requireArray("liabilities", plan.liabilities)],
    ["incomeExpense.lines", requireArray("incomeExpense.lines", plan.incomeExpense?.lines)],
    ["riskContracts", requireArray("riskContracts", plan.riskContracts)],
    ["trackingSnapshots", requireArray("trackingSnapshots", plan.trackingSnapshots)]
  ];
  for (const [path, entries] of collections) {
    const seen = new Set();
    entries.forEach((entry, index) => {
      validateId(entry, path, index);
      if (!entry?.id) return;
      if (seen.has(entry.id)) warn("duplicate-id", `${path}[${index}].id`, `Doppelte ID ${entry.id}`, "error");
      seen.add(entry.id);
    });
  }
  (plan.assets || []).forEach((asset, index) => {
    if (!ASSET_TYPES.has(asset.type)) warn("invalid-asset-type", `assets[${index}].type`, "Unbekannter Vermögenstyp", "error");
    ["currentValue", "annualYield", "monthlyContribution", "monthlyCashflow", "saleValue", "saleCosts", "saleCostsRate"].forEach((field) => validateNumber(asset, field, "assets", index));
    ["startDate", "endDate"].forEach((field) => validateDate(asset, field, "assets", index));
    if (Number(asset.currentValue || 0) < 0) warn("negative-asset", `assets[${index}].currentValue`, "Negativer Vermögenswert ohne fachliche Kennzeichnung");
    if (Number(asset.annualYield || 0) < -1 || Number(asset.annualYield || 0) > 2) warn("yield-out-of-range", `assets[${index}].annualYield`, "Rendite liegt außerhalb der technischen Prüfgrenze");
    if (asset.type === "property" && Number(asset.saleCostsRate || 0) < 0) warn("negative-sale-cost-rate", `assets[${index}].saleCostsRate`, "Verkaufskostenquote darf nicht negativ sein");
    if (asset.type === "property" && asset.cashflowMode === "calculated" && !Number(asset.monthlyGrossRent || asset.rent || 0)) warn("property-rent-missing", `assets[${index}]`, "Berechneter Immobilien-Cashflow ohne Monatsmiete");
  });
  (plan.incomeExpense?.lines || []).forEach((line, index) => {
    if (!INCOME_KINDS.has(line.kind)) warn("invalid-income-kind", `incomeExpense.lines[${index}].kind`, "Unbekannte Einnahmen-/Ausgabenart", "error");
    if (!Array.isArray(line.monthly) || line.monthly.length !== 12) warn("incomplete-month-series", `incomeExpense.lines[${index}].monthly`, "Monatsreihe muss genau zwölf Werte enthalten");
    [...(Array.isArray(line.monthly) ? line.monthly : []), ...(Array.isArray(line.actualMonthly) ? line.actualMonthly : [])].forEach((value, valueIndex) => {
      if (!Number.isFinite(Number(value))) warn("invalid-number", `incomeExpense.lines[${index}].monthly[${valueIndex % 12}]`, "Monatswert muss eine endliche Zahl sein", "error");
    });
    validateNumber(line, "share", "incomeExpense.lines", index);
  });
  (plan.liabilities || []).forEach((loan, index) => {
    ["remainingBalance", "originalAmount", "interestRate", "repaymentRate", "monthlyPayment", "repaymentFreeMonths", "termMonths"].forEach((field) => validateNumber(loan, field, "liabilities", index));
    ["startDate", "endDate"].forEach((field) => validateDate(loan, field, "liabilities", index));
    if (Number(loan.repaymentRate || 0) > 0 && Number(loan.remainingBalance || 0) <= 0) warn("repayment-without-balance", `liabilities[${index}]`, "Tilgungsrate ohne positive Restschuld");
    if (loan.repaymentMode === "annuity" && Number(loan.monthlyPayment || 0) > 0 && Number(loan.monthlyPayment || 0) <= Number(loan.remainingBalance || 0) * Number(loan.interestRate || 0) / 12) warn("annuity-below-interest", `liabilities[${index}].monthlyPayment`, "Annuität deckt die laufenden Zinsen nicht", "error");
    if (loan.propertyId && !(plan.assets || []).some((asset) => asset.id === loan.propertyId)) warn("missing-linked-property", `liabilities[${index}].propertyId`, "Verknüpfte Immobilie wurde nicht gefunden");
  });
  (plan.riskContracts || []).forEach((contract, index) => {
    if (!RISK_TYPES.has(contract.type)) warn("invalid-risk-type", `riskContracts[${index}].type`, "Unbekannte Versicherungsart", "error");
    ["monthlyPremium", "insuredSum", "monthlyBenefit", "annualIncrease"].forEach((field) => validateNumber(contract, field, "riskContracts", index));
    ["startDate", "endDate"].forEach((field) => validateDate(contract, field, "riskContracts", index));
    if (contract.startDate && contract.endDate && contract.startDate > contract.endDate) warn("risk-date-order", `riskContracts[${index}]`, "Versicherungsbeginn liegt nach dem Ablaufdatum", "error");
    if (Number(contract.monthlyPremium || 0) < 0) warn("negative-risk-premium", `riskContracts[${index}].monthlyPremium`, "Versicherungsbeitrag darf nicht negativ sein");
  });
  if (Number(plan.forecastSettings?.withdrawalYears || 0) <= 0) warn("invalid-withdrawal-years", "forecastSettings.withdrawalYears", "Entnahmejahre müssen größer als null sein", "error");
  if (plan.forecastSettings?.pensionSettings && !["rente", "entnahme"].includes(plan.forecastSettings.pensionSettings.mode)) warn("invalid-pension-mode", "forecastSettings.pensionSettings.mode", "Unbekannter Rentenmodus", "error");
  return warnings;
}

export function calculateSavings(plan, cashflow) {
  const monthlySavings = roundMoney(cashflow.monthly[0]?.savings || 0);
  const annualSavings = roundMoney(cashflow.annual.savings || 0);
  const annualIncome = roundMoney(cashflow.annual.grossIncome || 0);
  return {
    monthlySavings,
    annualSavings,
    savingsRate: annualIncome ? roundMoney((annualSavings / annualIncome) * 100) : 0,
    targetRate: roundMoney(Number(plan.savingsSettings?.targetRate || 0)),
    targetAmount: roundMoney(Number(plan.savingsSettings?.targetAmount || 0)),
    targetGap: roundMoney(Number(plan.savingsSettings?.targetAmount || 0) - annualSavings)
  };
}

export function calculateRisk(plan, balance, cashflow) {
  const settings = {
    deathNeedYears: 10,
    additionalDeathNeed: 0,
    includeLiabilitiesInDeathNeed: false,
    offsetPositiveNetWorth: true,
    disabilityNeedPercent: 100,
    disabilityMinimumNeed: 0,
    ...(plan.riskSettings || {})
  };
  const referenceDate = projectionStart(plan).iso;
  const sourceContracts = plan.riskContracts || [];
  const contracts = sourceContracts.map((contract) => {
    const active = contractIsActiveOnDate(contract, referenceDate);
    return { ...contract, active, monthlyPremium: roundMoney(contract.monthlyPremium || 0) };
  });
  const activeContracts = contracts.filter((contract) => contract.active !== false);
  const deathCoverage = roundMoney(sum(activeContracts.filter((contract) => contract.type === "death").map((contract) => contract.insuredSum)));
  const disabilityCoverage = roundMoney(sum(activeContracts.filter((contract) => contract.type === "disability").map((contract) => contract.monthlyBenefit)));
  const privateExpenses = roundMoney(cashflow.monthly?.[0]?.manualPrivateExpense ?? cashflow.privateExpenses ?? 0);
  const deathNeed = roundMoney(privateExpenses * 12 * Math.max(0, Number(settings.deathNeedYears || 0)) + Number(settings.additionalDeathNeed || 0) + (settings.includeLiabilitiesInDeathNeed ? Math.abs(Number(balance.liabilities || 0)) : 0));
  const availableCapital = settings.offsetPositiveNetWorth === false ? 0 : Math.max(0, Number(balance.netWorth || 0));
  const disabilityNeed = roundMoney(Math.max(Number(settings.disabilityMinimumNeed || 0), privateExpenses * Math.max(0, Number(settings.disabilityNeedPercent || 0)) / 100));
  const referenceYear = forecastReferenceYear(plan);
  const monthlyPremiums = monthlyInsurancePremium(plan, 0, referenceYear);
  const annualPremiums = roundMoney(sum(Array.from({ length: 12 }, (_, monthIndex) => monthlyInsurancePremium(plan, monthIndex, referenceYear))));
  return {
    deathCoverage,
    deathNeed,
    deathAvailableCapital: roundMoney(availableCapital),
    deathGap: roundMoney(deathNeed - deathCoverage - availableCapital),
    deathCoverageRatio: deathNeed ? roundMoney(((deathCoverage + availableCapital) / deathNeed) * 100) : 0,
    disabilityCoverage,
    disabilityNeed,
    disabilityGap: roundMoney(disabilityNeed - disabilityCoverage),
    disabilityCoverageRatio: disabilityNeed ? roundMoney((disabilityCoverage / disabilityNeed) * 100) : 0,
    monthlyPremiums,
    annualPremiums,
    activeContractCount: activeContracts.length,
    inactiveContractCount: contracts.length - activeContracts.length,
    contracts,
    settings
  };
}

export function calculateTracking(plan) {
  const snapshots = (plan.trackingSnapshots || []).map((snapshot, index) => ({
    id: snapshot.id || `snapshot-${snapshot.date || index}`,
    date: snapshot.date,
    total: roundMoney(snapshot.total),
    netWorth: roundMoney(snapshot.netWorth ?? snapshot.total),
    byType: Object.fromEntries(Object.entries(snapshot.byType || {}).map(([type, value]) => [type, roundMoney(value)])),
    debt: roundMoney(snapshot.debt || 0),
    note: snapshot.note || ""
  })).sort((firstSnapshot, secondSnapshot) => String(firstSnapshot.date || "").localeCompare(String(secondSnapshot.date || "")));
  const first = snapshots[0]?.netWorth || 0;
  const latest = snapshots[snapshots.length - 1]?.netWorth || 0;
  return {
    snapshots,
    first,
    latest,
    change: roundMoney(latest - first),
    changePercent: first ? roundMoney(((latest - first) / first) * 100) : 0
  };
}

export function calculateLiquidity(plan, balance, cashflow) {
  const liquidityAssets = (plan.assets || []).filter((asset) => asset.type === "liquidity");
  const liquidityTotal = roundMoney(sum(liquidityAssets.map((asset) => asset.currentValue)));
  const creditTotal = roundMoney(sum((plan.liabilities || []).map((loan) => loan.remainingBalance)));
  const monthlyCreditPayment = roundMoney(sum(calculateLoanSchedule(plan).map((loanSchedule) => loanSchedule.schedule[0]?.payment || 0)));
  const monthlyIncome = roundMoney(cashflow.monthly[0]?.grossIncome || 0);
  return {
    liquidityTotal,
    liquidityShare: balance.grossAssets ? roundMoney((liquidityTotal / balance.grossAssets) * 100) : 0,
    creditTotal,
    monthlyCreditPayment,
    creditPaymentRate: monthlyIncome ? roundMoney((monthlyCreditPayment / monthlyIncome) * 100) : 0,
    freeMonthlyCashflow: roundMoney((cashflow.monthly[0]?.cashflow || 0) - monthlyCreditPayment)
  };
}

export function calculateProperties(plan, loanSchedules = calculateLoanSchedule(plan)) {
  const sourceProperties = (plan.assets || []).filter((asset) => asset.type === "property");
  const propertyLoans = (plan.liabilities || []).filter((loan) => loan.assetType === "property" || loan.propertyId);
  const properties = sourceProperties.map((asset) => {
    const linkedLoans = propertyLoans.filter((loan) => loan.propertyId === asset.id);
    const loanBalance = roundMoney(sum(linkedLoans.map((loan) => loan.remainingBalance)));
    const debtService = roundMoney(sum(linkedLoans.map((loan) => loanSchedules.find((entry) => entry.loanId === loan.id)?.schedule[0]?.payment || 0)));
    const grossRent = roundMoney(asset.monthlyGrossRent || asset.rent || 0);
    const operatingCosts = roundMoney(sum([
      asset.operatingCosts,
      asset.houseMoney,
      asset.managementCosts,
      asset.maintenanceReserve,
      asset.vacancyReserve,
      asset.propertyTaxMonthly,
      asset.otherPropertyCosts
    ]));
    const netOperatingIncome = roundMoney(grossRent - operatingCosts);
    const calculatedCashflow = roundMoney(netOperatingIncome - debtService);
    const effectiveCashflow = asset.cashflowMode === "calculated" ? calculatedCashflow : roundMoney(asset.monthlyCashflow || 0);
    const currentValue = roundMoney(asset.currentValue || 0);
    const saleValue = roundMoney(asset.saleValue == null || asset.saleValue === "" ? currentValue : asset.saleValue);
    const saleCosts = roundMoney(Number(asset.saleCosts || 0) + saleValue * Number(asset.saleCostsRate || 0));
    const netSaleProceeds = roundMoney(saleValue - saleCosts - loanBalance);
    const equity = roundMoney(currentValue - loanBalance);
    return {
      ...asset,
      propertyUse: asset.propertyUse === "home" ? "home" : "investment",
      loanBalance,
      loanCount: linkedLoans.length,
      debtService,
      grossRent,
      operatingCosts,
      netOperatingIncome,
      calculatedCashflow,
      effectiveCashflow,
      equity,
      loanToValueRate: currentValue ? roundMoney((loanBalance / currentValue) * 100) : loanBalance ? 100 : 0,
      equityRate: currentValue ? roundMoney((equity / currentValue) * 100) : 0,
      overFinancedBy: roundMoney(Math.max(loanBalance - currentValue, 0)),
      grossYield: currentValue ? roundMoney((grossRent * 12 / currentValue) * 100) : 0,
      netYield: currentValue ? roundMoney((netOperatingIncome * 12 / currentValue) * 100) : 0,
      saleValue,
      saleCosts,
      netSaleProceeds
    };
  });
  const propertyValue = roundMoney(sum(properties.map((asset) => asset.currentValue)));
  const propertyCashflow = roundMoney(sum(properties.map((asset) => asset.effectiveCashflow)));
  const propertyLoanTotal = roundMoney(sum(propertyLoans.map((loan) => loan.remainingBalance)));
  const linkedPropertyLoanTotal = roundMoney(sum(properties.map((asset) => asset.loanBalance)));
  const netPropertyValue = roundMoney(propertyValue - propertyLoanTotal);
  return {
    count: properties.length,
    propertyValue,
    propertyCashflow,
    propertyLoanTotal,
    linkedPropertyLoanTotal,
    unassignedPropertyLoanTotal: roundMoney(Math.max(propertyLoanTotal - linkedPropertyLoanTotal, 0)),
    loanToValueRate: propertyValue ? roundMoney((propertyLoanTotal / propertyValue) * 100) : propertyLoanTotal ? 100 : 0,
    equityRate: propertyValue ? roundMoney((netPropertyValue / propertyValue) * 100) : 0,
    grossRent: roundMoney(sum(properties.map((asset) => asset.grossRent))),
    operatingCosts: roundMoney(sum(properties.map((asset) => asset.operatingCosts))),
    debtService: roundMoney(sum(properties.map((asset) => asset.debtService))),
    saleCosts: roundMoney(sum(properties.map((asset) => asset.saleCosts))),
    netSaleProceeds: roundMoney(sum(properties.map((asset) => asset.netSaleProceeds))),
    netPropertyValue,
    properties
  };
}

export function calculatePlan(plan) {
  const balance = calculateBalance(plan);
  const cashflow = calculateCashflow(plan);
  const forecast = calculateForecast(plan, balance, cashflow);
  const savings = calculateSavings(plan, cashflow);
  const risk = calculateRisk(plan, balance, cashflow);
  const tracking = calculateTracking(plan);
  const liquidity = calculateLiquidity(plan, balance, cashflow);
  const loanSchedules = calculateLoanSchedule(plan);
  const properties = calculateProperties(plan, loanSchedules);
  return {
    policyVersion: CALCULATION_POLICY_VERSION,
    warnings: validatePlan(plan),
    balance,
    cashflow,
    forecast,
    savings,
    risk,
    tracking,
    liquidity,
    properties,
    loanSchedules
  };
}
