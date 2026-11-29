// Salary for one month: pro-rated for joining/leaving, leave beyond the paid quota is deducted,
// then PF and ESI. A "day" is a calendar day; a half day counts 0.5. Unused paid leave does not carry forward.
const { deductions, wageBase, ESI_LIMIT } = require('./payroll');

const DAY = 86400000;
const utc = (s) => Date.parse(`${s}T00:00:00Z`);
const daysBetween = (a, b) => Math.max(0, Math.round((utc(b) - utc(a)) / DAY) + 1);
const later = (a, b) => (a > b ? a : b);
const earlier = (a, b) => (a < b ? a : b);

function monthBounds(month) {
  const [y, m] = month.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { first: `${month}-01`, last: `${month}-${days}`, days };
}

function slip(employee, leaves, month) {
  const { first, last, days } = monthBounds(month);
  const start = later(first, employee.join_date);
  const end = employee.left_date ? earlier(last, employee.left_date) : last;
  const employedDays = start > end ? 0 : daysBetween(start, end);
  const leaveDays = leaves.reduce((n, l) => {
    const a = later(l.from_date, start), b = earlier(l.to_date, end);
    if (a > b) return n;
    return n + (l.half_day ? 0.5 : daysBetween(a, b));
  }, 0);
  const unpaidDays = Math.max(0, leaveDays - employee.paid_leaves);
  const round = (n) => Math.round(n * 100) / 100;
  const earned = round((employee.salary * employedDays) / days);
  const deduction = Math.min(earned, round((employee.salary * unpaidDays) / days));
  const payable = round(earned - deduction);
  const s = deductions(employee, month, payable, Math.max(0, employedDays - unpaidDays));
  return {
    month, monthly_salary: employee.salary, days_in_month: days, employed_days: employedDays,
    leave_days: leaveDays, paid_leaves: employee.paid_leaves, unpaid_days: unpaidDays,
    earned, deduction, ...s,
    esi_over_limit: Boolean(employee.esi) && wageBase(employee.salary, employee.basic) > ESI_LIMIT,
    net: round(payable - s.pf_employee - s.esi_employee),
    employer_cost: round(payable + s.pf_employer + s.eps_employer + s.edli + s.pf_admin + s.esi_employer),
  };
}

module.exports = { slip, monthBounds };
