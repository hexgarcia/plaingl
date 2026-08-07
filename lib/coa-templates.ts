// Hard-coded starter charts of accounts offered when creating a new entity.
//
// These are pure data (no server/client imports) so both the New-entity modal
// (labels/descriptions) and the addEntity server action (building the ledger
// text) can import them. Account names follow the app's convention: a root
// type (Assets | Liabilities | Equity | Income | COGS | Expenses) followed by
// CamelCase, colon-separated segments — e.g. "Expenses:Office:Supplies".

export interface CoaTemplate {
  id: string;
  label: string;
  description: string;
  accounts: string[];
}

// A fixed, early open date so the accounts always precede any future
// transactions the user enters.
const OPEN_DATE = "2020-01-01";

/** A typical chart for a SERVICE-based business (agency, consulting, trades). */
const SERVICE: CoaTemplate = {
  id: "service",
  label: "Service-based business",
  description: "Consulting, agencies, professional services — no inventory.",
  accounts: [
    // Assets
    "Assets:Bank:Checking",
    "Assets:Bank:Savings",
    "Assets:UndepositedFunds",
    "Assets:AccountsReceivable",
    "Assets:PrepaidExpenses",
    // Liabilities
    "Liabilities:AccountsPayable",
    "Liabilities:CreditCard",
    "Liabilities:SalesTaxPayable",
    "Liabilities:PayrollTaxPayable",
    // Equity
    "Equity:Owner",
    "Equity:OwnerDraws",
    "Equity:RetainedEarnings",
    // Income
    "Income:ServiceRevenue",
    "Income:ConsultingIncome",
    "Income:Interest",
    // COGS (cost of delivering the service)
    "COGS:Subcontractors",
    "COGS:DirectLabor",
    // Expenses
    "Expenses:Advertising",
    "Expenses:BankFees",
    "Expenses:Insurance",
    "Expenses:Meals",
    "Expenses:Office:Supplies",
    "Expenses:Office:Software",
    "Expenses:Payroll",
    "Expenses:PayrollTaxes",
    "Expenses:ProfessionalFees",
    "Expenses:Rent",
    "Expenses:Travel",
    "Expenses:Utilities",
  ],
};

/** A typical chart for a PRODUCT-based business (retail, wholesale, e-commerce). */
const PRODUCT: CoaTemplate = {
  id: "product",
  label: "Product-based business",
  description: "Retail, wholesale, e-commerce — tracks inventory & COGS.",
  accounts: [
    // Assets
    "Assets:Bank:Checking",
    "Assets:Bank:Savings",
    "Assets:UndepositedFunds",
    "Assets:AccountsReceivable",
    "Assets:Inventory",
    "Assets:PrepaidExpenses",
    "Assets:FixedAssets:Equipment",
    "Assets:FixedAssets:AccumulatedDepreciation",
    // Liabilities
    "Liabilities:AccountsPayable",
    "Liabilities:CreditCard",
    "Liabilities:SalesTaxPayable",
    "Liabilities:PayrollTaxPayable",
    "Liabilities:Loan",
    // Equity
    "Equity:Owner",
    "Equity:OwnerDraws",
    "Equity:RetainedEarnings",
    // Income
    "Income:Sales:Products",
    "Income:Sales:Shipping",
    "Income:SalesDiscounts",
    "Income:Interest",
    // COGS
    "COGS:PurchasesResale",
    "COGS:Freight",
    "COGS:Packaging",
    "COGS:MerchantFees",
    // Expenses
    "Expenses:Advertising",
    "Expenses:BankFees",
    "Expenses:Depreciation",
    "Expenses:Insurance",
    "Expenses:Payroll",
    "Expenses:PayrollTaxes",
    "Expenses:Rent",
    "Expenses:Software",
    "Expenses:Supplies",
    "Expenses:Travel",
    "Expenses:Utilities",
  ],
};

/** A typical chart for a NON-PROFIT organization (functional-expense oriented). */
const NONPROFIT: CoaTemplate = {
  id: "nonprofit",
  label: "Non-profit organization",
  description: "Charities & associations — donor-restricted net assets.",
  accounts: [
    // Assets
    "Assets:Bank:Checking",
    "Assets:Bank:Savings",
    "Assets:AccountsReceivable",
    "Assets:PledgesReceivable",
    "Assets:PrepaidExpenses",
    // Liabilities
    "Liabilities:AccountsPayable",
    "Liabilities:CreditCard",
    "Liabilities:PayrollTaxPayable",
    "Liabilities:DeferredRevenue",
    // Equity (net assets)
    "Equity:NetAssets:WithoutDonorRestrictions",
    "Equity:NetAssets:WithDonorRestrictions",
    // Income (support & revenue)
    "Income:Contributions:Individual",
    "Income:Contributions:Corporate",
    "Income:Grants",
    "Income:MembershipDues",
    "Income:ProgramServiceRevenue",
    "Income:FundraisingEvents",
    "Income:Interest",
    // Expenses (by function)
    "Expenses:ProgramServices",
    "Expenses:ManagementAndGeneral",
    "Expenses:Fundraising",
    "Expenses:Salaries",
    "Expenses:PayrollTaxes",
    "Expenses:EmployeeBenefits",
    "Expenses:Rent",
    "Expenses:Utilities",
    "Expenses:Office:Supplies",
    "Expenses:Insurance",
    "Expenses:ProfessionalFees",
    "Expenses:Travel",
    "Expenses:Depreciation",
  ],
};

/** All starter templates, keyed by id. Order defines menu order. */
export const COA_TEMPLATES: Record<string, CoaTemplate> = {
  service: SERVICE,
  product: PRODUCT,
  nonprofit: NONPROFIT,
};

/** Templates as an ordered list (handy for rendering menus). */
export const COA_TEMPLATE_LIST: CoaTemplate[] = [SERVICE, PRODUCT, NONPROFIT];

/**
 * Build the Beancount `open` directives for a template id, e.g.
 *   2020-01-01 open Assets:Bank:Checking USD
 * Returns "" for an unknown id (caller treats that as "empty ledger").
 */
export function templateOpenDirectives(
  id: string,
  currency = "USD"
): string {
  const t = COA_TEMPLATES[id];
  if (!t) return "";
  return (
    t.accounts
      .map((account) => `${OPEN_DATE} open ${account} ${currency}`)
      .join("\n") + "\n"
  );
}
