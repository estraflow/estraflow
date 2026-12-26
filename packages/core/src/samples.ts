/** Fictional sample data for test runs and templates. No real people or companies. */
export const SALES_ROWS = [
  { rep: 'Aarav Mehta', region: 'West', deals: 5, revenue: 212000 },
  { rep: 'Diya Sharma', region: 'North', deals: 3, revenue: 148000 },
  { rep: 'Kabir Rao', region: 'South', deals: 6, revenue: 241000 },
  { rep: 'Meera Iyer', region: 'East', deals: 2, revenue: 96000 },
  { rep: 'Rohan Das', region: 'West', deals: 4, revenue: 149000 },
];
export const EVENTS = [
  { title: 'Intro call: Kaveri Foods', time: '11:00', company: 'Kaveri Foods', attendees: ['Ananya Rao (Head of Sales)', 'Vikram Pillai (Ops)'] },
  { title: 'Weekly team sync', time: '15:30', company: 'YourCompany', attendees: ['Sales team'] },
];
export const MS_EVENTS = [
  { title: 'Quarterly review: Lotus Retail', time: '10:00', company: 'Lotus Retail', attendees: ['Neha Kapoor (Owner)', 'Arjun Shah (Finance)'] },
];
export const HQ: Record<string, Record<string, unknown>> = {
  'kaveri foods': {
    summary: 'Packaged foods maker in Mysuru, about 120 staff. Came in through a webinar in October.',
    people: [{ name: 'Ananya Rao', role: 'Head of Sales', lastTouch: 'Email, 12 days ago: asked about WhatsApp follow-ups' }, { name: 'Vikram Pillai', role: 'Operations', lastTouch: 'None yet' }],
    openDeals: [{ name: 'Sales automation pilot', stage: 'Discovery', value: 180000 }],
    notes: ['Uses Google Workspace and HubSpot Free', 'Budget review in January'],
  },
  'northwind supplies': {
    summary: 'Office supplies vendor. Paid 14 invoices this year, average ₹22,000.',
    people: [{ name: 'Accounts team', role: 'Billing' }], openDeals: [], notes: ['Net-30 terms', 'One disputed invoice in August'],
  },
};
export const SAMPLE_EMAIL = {
  from: 'billing@northwind-supplies.example',
  subject: 'Invoice INV-2041 from Northwind Supplies',
  body: 'Hello,\n\nPlease find attached invoice INV-2041 for the Q4 office furniture order.\n\nAmount due: ₹68,500\nDue date: 15 January 2027\n\nThank you,\nNorthwind Supplies Accounts',
  attachments: ['INV-2041.pdf'],
};
export const SAMPLE_LEAD = {
  name: 'Priya Nair', email: 'priya@kaverifoods.example', company: 'Kaveri Foods', phone: '+91 98xxxxxx21',
  message: 'We need pricing for 20 users and would like a demo this week. Our current follow-ups are all manual.',
};
export const SAMPLE_RAZORPAY = { id: 'pay_Nx81fA2', amount: 249900, currency: 'INR', email: 'priya@kaverifoods.example', contact: '+91 98xxxxxx21', method: 'upi', notes: { plan: 'Team' } };
export const SAMPLE_STRIPE = { id: 'in_1Q2x', amount_paid: 4900, currency: 'usd', customer_email: 'sam@lotusretail.example' };
export const SAMPLE_WEBHOOK = { event: 'order.created', order_id: 'ORD-1182', amount: 4200, customer: 'Lotus Retail' };
export const SAMPLE_FEEDBACK = { name: 'Arjun Shah', phone: '+91 98xxxxxx67', message: 'Waited 40 minutes for our table and the food arrived cold. Quite disappointed this time.' };
export const SAMPLE_JOINER = { name: 'Neha Kapoor', email: 'neha.kapoor@yourcompany.example', team: 'Customer success', start_date: '4 January 2027' };
export const SAMPLE_BOOKING = { event: 'invitee.created', name: 'Rohan Das', email: 'rohan@lotusretail.example', eventType: 'First consultation (30 min)', startTime: '2027-01-05T05:30:00Z', endTime: '2027-01-05T06:00:00Z', answers: { 'Phone number': '+91 98xxxxxx45' } };
