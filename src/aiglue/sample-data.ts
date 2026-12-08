import { toCsv, type Table } from "./csv";

/**
 * Made-up sheets and files for the example workflows, so the local app has something to read.
 * No real people, partners or data.
 */

export const SAMPLE_CONNECTION = "team-sheets";

export const sampleSheets: Record<string, Table> = {
  [`${SAMPLE_CONNECTION}/Partner questions (example)/Questions`]: {
    columns: ["Question", "What they've seen", "Raised by"],
    rows: [
      { "Question": "Why did weekly active users drop last week?", "What they've seen": "The usage dashboard shows about 8% fewer users than the week before.", "Raised by": "Partner success" },
      { "Question": "Is the new onboarding flow improving activation?", "What they've seen": "More sign-ups finishing setup since the change, but only anecdotally.", "Raised by": "Growth team" },
      { "Question": "What counts as an active account in the monthly report?", "What they've seen": "Two reports give different numbers for the same month.", "Raised by": "Finance" },
      { "Question": "Why are refunds higher in the north region?", "What they've seen": "Refund requests from the north region doubled in November.", "Raised by": "Regional lead" },
      { "Question": "Which plan has the best retention after 90 days?", "What they've seen": "Sales believe the annual plan retains better, without data.", "Raised by": "Sales operations" },
      { "Question": "Did the price change affect conversion from trial?", "What they've seen": "Trial-to-paid looks flat on the dashboard since the change.", "Raised by": "Pricing working group" },
    ],
  },
  [`${SAMPLE_CONNECTION}/Support tickets (example)/Tickets`]: {
    columns: ["Ticket", "Subject", "Message"],
    rows: [
      { "Ticket": "T-2041", "Subject": "Charged for two seats", "Message": "Our invoice this month lists two seats but we only have one user." },
      { "Ticket": "T-2042", "Subject": "Locked out", "Message": "After three wrong passwords my account is locked and the unlock email never arrives." },
      { "Ticket": "T-2043", "Subject": "Monthly report is empty", "Message": "The usage report for November shows no data, although we used the app every day." },
      { "Ticket": "T-2044", "Subject": "Calendar sync stopped", "Message": "Meetings no longer appear since we reconnected our calendar on Monday." },
      { "Ticket": "T-2045", "Subject": "Question about the roadmap", "Message": "Are you planning an offline mode for the mobile app?" },
      { "Ticket": "T-2046", "Subject": "Export to spreadsheet fails", "Message": "Exporting the weekly report to a spreadsheet gives an error after a few seconds." },
    ],
  },
};

const feedback: Table = {
  columns: ["id", "comment"],
  rows: [
    { id: "c-101", comment: "I was charged twice this month and nobody has answered my email." },
    { id: "c-102", comment: "The new export button is great, it saves me ten minutes every morning." },
    { id: "c-103", comment: "App crashes when I open settings on my tablet." },
    { id: "c-104", comment: "Could you add a dark theme to the reports page?" },
    { id: "c-105", comment: "Support replied within an hour and fixed my login problem. Very helpful." },
    { id: "c-106", comment: "Invoices show the wrong company address since the last update." },
    { id: "c-107", comment: "Search results take far too long to load when filtering by date." },
    { id: "c-108", comment: "Thanks for the quick onboarding call, the team understood our setup." },
  ],
};

const metricDefinitions = `# Metric definitions (example)

- **Weekly active users**: people who opened the app at least once in the last seven days.
- **Active account**: an account with at least one active user in the calendar month.
- **Activation**: a new account that finishes setup within 14 days of signing up.
- **Trial-to-paid conversion**: share of trials that become paid accounts within 30 days.
- **90-day retention**: share of new paid accounts still paying 90 days later.
- **Refund rate**: refunds issued in a month divided by payments taken in that month.
`;

export const sampleFiles: Record<string, string> = {
  "inputs/feedback.csv": toCsv(feedback),
  "reference/metric-definitions.md": metricDefinitions,
};

// Database --------------------------------------------------------------------------------------

export const SAMPLE_DATABASE = "warehouse";

/** Made-up tables for the simulated database connection: support cases from small-business customers. */
export const sampleDatabases: Record<string, Record<string, Table>> = {
  [SAMPLE_DATABASE]: {
    cases: {
      columns: ["case_id", "customer", "product_area", "opened", "status", "priority", "summary"],
      rows: [
        { case_id: "CS-48211", customer: "Maple Street Bakery", product_area: "Bank feeds", opened: "2026-12-01", status: "Escalated", priority: "High", summary: "Bank transactions stopped importing after the customer reconnected their account; three days missing." },
        { case_id: "CS-48214", customer: "Ridgeview Plumbing", product_area: "Payroll", opened: "2026-12-02", status: "Open", priority: "Medium", summary: "Asks how to add a bonus to a single payroll run." },
        { case_id: "CS-48230", customer: "Lantern Bookkeeping", product_area: "Invoicing", opened: "2026-12-02", status: "Escalated", priority: "High", summary: "Clients say invoice emails never arrive; the customer has resent them twice." },
        { case_id: "CS-48233", customer: "Bluefin Bike Repair", product_area: "Login & access", opened: "2026-12-03", status: "Resolved", priority: "Low", summary: "Locked out after changing phone; two-step verification reset done on the call." },
        { case_id: "CS-48241", customer: "Oakridge Dental", product_area: "Payroll", opened: "2026-12-03", status: "Escalated", priority: "Urgent", summary: "Quarterly payroll tax form rejected; the customer is worried about a late penalty." },
        { case_id: "CS-48252", customer: "Copper Kettle Cafe", product_area: "Sales tax", opened: "2026-12-04", status: "Open", priority: "Medium", summary: "Sales tax on recent invoices looks too high since the start of the month." },
        { case_id: "CS-48260", customer: "Northgate Florists", product_area: "Bank feeds", opened: "2026-12-05", status: "Escalated", priority: "Medium", summary: "Every card transaction appears twice since the bank connection was refreshed." },
        { case_id: "CS-48266", customer: "Hillside Yoga Studio", product_area: "Payments", opened: "2026-12-05", status: "Resolved", priority: "Low", summary: "Wanted to know when card payments reach the bank account." },
      ],
    },
    contacts_monthly: {
      columns: ["month", "product_area", "contacts", "escalated", "resolved_first_contact"],
      rows: [
        { month: "2026-11", product_area: "Bank feeds", contacts: "1840", escalated: "212", resolved_first_contact: "1190" },
        { month: "2026-11", product_area: "Payroll", contacts: "1325", escalated: "158", resolved_first_contact: "870" },
        { month: "2026-11", product_area: "Invoicing", contacts: "960", escalated: "74", resolved_first_contact: "702" },
        { month: "2026-11", product_area: "Sales tax", contacts: "610", escalated: "66", resolved_first_contact: "390" },
      ],
    },
  },
};

// Tool data ---------------------------------------------------------------------------------------

/** What the simulated case-history tool knows about each customer. The businesses are invented. */
export const sampleCustomers: Record<string, { since: string; plan: string; earlierCases: string; lastNote: string }> = {
  "Maple Street Bakery": { since: "2021", plan: "Standard", earlierCases: "2 in the last 90 days: bank feed disconnected (October), login reset (September).", lastNote: "Reconnected the bank on 28 Nov after their bank changed its sign-in." },
  "Ridgeview Plumbing": { since: "2019", plan: "Payroll", earlierCases: "None in the last 90 days.", lastNote: "Runs payroll every two weeks for 6 employees." },
  "Lantern Bookkeeping": { since: "2022", plan: "Pro", earlierCases: "1 in the last 90 days: custom email domain set up (November).", lastNote: "Switched invoice emails to send from their own domain on 25 Nov." },
  "Bluefin Bike Repair": { since: "2023", plan: "Starter", earlierCases: "None in the last 90 days.", lastNote: "New phone; verification reset completed." },
  "Oakridge Dental": { since: "2018", plan: "Payroll", earlierCases: "1 in the last 90 days: employee address change (October).", lastNote: "Moved to a new state tax account number in November." },
  "Copper Kettle Cafe": { since: "2020", plan: "Standard", earlierCases: "None in the last 90 days.", lastNote: "Opened a second location in a different city in November." },
  "Northgate Florists": { since: "2021", plan: "Standard", earlierCases: "1 in the last 90 days: bank feed refresh (November).", lastNote: "Refreshed the bank connection on 3 Dec." },
  "Hillside Yoga Studio": { since: "2024", plan: "Starter", earlierCases: "None in the last 90 days.", lastNote: "Takes card payments at the front desk." },
};

/** Help articles the simulated search finds. */
export const sampleArticles: { title: string; text: string }[] = [
  { title: "Bank feed stopped updating", text: "When a bank changes its sign-in, the connection needs re-authorising. Ask the customer to reconnect from the bank feeds page, then pick the start date of the missing transactions to import them." },
  { title: "Duplicate transactions after reconnecting a bank", text: "Refreshing a bank connection can import card transactions a second time. Exclude the duplicates in bulk from the review list; do not delete the originals." },
  { title: "Invoice emails not delivered", text: "Emails sent from a custom domain need the domain's sender records set up. Until then, invoices are often filtered as spam. Switch back to the default sender while the records are added." },
  { title: "Payroll tax form rejected", text: "A rejected quarterly form usually means the state tax account number does not match the agency's records. Correct the number and resubmit before the deadline; penalties are not charged for a corrected filing made on time." },
  { title: "Sales tax rate changed", text: "Rates follow the address on each invoice. A business with a new location should add it so the right local rate is used; check that the ship-from address is set." },
  { title: "Resetting two-step verification", text: "Verify the customer's identity with the security questions, then send a reset link to the email on file. Never change the phone number during the call." },
];
