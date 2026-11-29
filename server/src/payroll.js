// Statutory deductions. Check these against EPFO / ESIC before relying on them; rules change.
// PF: ceiling Rs 25,000 from 17 Sep 2026 (Rs 15,000 before). Employee 12%, employer 12% (8.33% of it to
// pension when eligible), EDLI 0.5%, admin 0.5%. The establishment minimum admin charge is not applied here.
// ESI: employee 0.75%, employer 3.25%, each rounded up to a rupee; no employee share up to Rs 176 a day.
const RAISED_ON = '2026-09-17';
const ESI_LIMIT = 21000;

/** PF wages cannot be less than half of total pay; with no basic given, the whole salary counts. */
const wageBase = (salary, basic) => (basic ? Math.min(salary, Math.max(basic, salary / 2)) : salary);

/** Apply the PF ceiling. September 2026 is split 16 days at the old limit and 14 at the new, on a 30 day basis. */
function cappedPfWage(wage, month) {
  const changed = RAISED_ON.slice(0, 7);
  if (month < changed) return Math.min(wage, 15000);
  if (month > changed) return Math.min(wage, 25000);
  return Math.min((wage * 16) / 30, (15000 * 16) / 30) + Math.min((wage * 14) / 30, (25000 * 14) / 30);
}

/**
 * employee: {salary, basic, pf, eps, esi}; payable: salary earned this month after leave; paidDays: days paid for.
 */
function deductions(employee, month, payable, paidDays) {
  const share = employee.salary ? payable / employee.salary : 0;
  const wages = Math.round(wageBase(employee.salary, employee.basic) * share * 100) / 100;
  const out = { statutory_wages: wages, pf_employee: 0, pf_employer: 0, eps_employer: 0, edli: 0, pf_admin: 0, esi_employee: 0, esi_employer: 0 };
  if (employee.pf && wages > 0) {
    const base = cappedPfWage(wages, month);
    const total = Math.round(base * 0.12);
    out.pf_employee = total;
    out.eps_employer = employee.eps ? Math.round(base * 0.0833) : 0;
    out.pf_employer = total - out.eps_employer;
    out.edli = Math.round(base * 0.005);
    out.pf_admin = Math.round(base * 0.005);
  }
  if (employee.esi && wages > 0) {
    const up = (n) => Math.ceil(n - 1e-9);
    out.esi_employee = paidDays > 0 && wages / paidDays <= 176 ? 0 : up(wages * 0.0075);
    out.esi_employer = up(wages * 0.0325);
  }
  return out;
}

module.exports = { deductions, cappedPfWage, wageBase, ESI_LIMIT };
