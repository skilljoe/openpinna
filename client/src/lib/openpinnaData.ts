// OpenPinna Civic Signal data layer.
// Evidence rule: every value carries a currency, timeframe, source, and confidence label.

export type EvidenceItem = {
  id: string;
  label: string;
  region: 'United States' | 'Canada';
  amount: number;
  currency: 'USD' | 'CAD';
  timeframe: string;
  source: string;
  confidence: 'high' | 'medium' | 'low';
  x: number;
  y: number;
  notes: string;
};

const coordinates: Record<string, [number, number]> = {
  WA: [30, 43], OR: [31, 50], CA: [31, 70], NV: [38, 64], ID: [39, 49], UT: [43, 60], AZ: [42, 73], MT: [47, 37], WY: [48, 50], CO: [52, 62], NM: [52, 74], AK: [7, 86], HI: [18, 93], ND: [55, 36], SD: [56, 46], NE: [58, 55], KS: [59, 64], OK: [59, 74], TX: [59, 86], MN: [65, 39], IA: [65, 53], MO: [66, 64], AR: [66, 75], LA: [66, 87], WI: [70, 43], IL: [71, 57], MS: [71, 78], AL: [75, 80], MI: [75, 47], IN: [75, 59], KY: [77, 68], TN: [76, 75], OH: [80, 59], GA: [80, 84], FL: [81, 96], WV: [82, 67], VA: [83, 73], NC: [84, 83], SC: [84, 90], PA: [87, 56], NY: [88, 45], MD: [88, 65], DE: [89, 66], NJ: [89, 56], CT: [91, 51], RI: [92, 50], MA: [92, 44], VT: [90, 38], NH: [92, 36], ME: [93, 28]
};

const amounts: Record<string, number> = {
  NY: 1094.4, CA: 332.4, IL: 330, MD: 81.2, PA: 59.2, TX: 45, FL: 38.5, WA: 34.3, VA: 4.6, OH: 35.2, MI: 28.7, GA: 25.3, NJ: 22.8, NC: 18.5, MA: 15.2, CO: 12.8, AZ: 11.5, TN: 9.2, MO: 8.7, LA: 7.3, CT: 6.8, OR: 5.9, NV: 5.1, IN: 4.8, WI: 4.2, MN: 3.8, AL: 3.2, SC: 2.9, KY: 2.5, OK: 2.1, KS: 1.9, IA: 1.8, AR: 1.6, UT: 1.5, MS: 1.4, NE: 1.3, NM: 1.2, HI: 1.1, DE: 0.9, WV: 0.9, ME: 0.8, ID: 0.8, RI: 0.7, NH: 0.6, MT: 0.6, AK: 0.5, VT: 0.4, ND: 0.4, WY: 0.3, SD: 0.3
};

const names: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming'
};

export const usEvidence: EvidenceItem[] = Object.keys(names).map((code) => ({
  id: code,
  label: names[code],
  region: 'United States',
  amount: amounts[code] ?? 0,
  currency: 'USD',
  timeframe: ['NY', 'CA', 'IL', 'MD', 'PA'].includes(code) ? '2009–2023' : '2010–2020 estimate',
  source: ['NY', 'CA', 'IL', 'MD', 'PA'].includes(code) ? 'High Rise Financial Study via The Epoch Times' : 'Compiled public reporting and city-level estimates',
  confidence: ['NY', 'CA', 'IL', 'MD', 'PA'].includes(code) ? 'high' : amounts[code] > 10 ? 'medium' : 'low',
  x: coordinates[code][0],
  y: coordinates[code][1],
  notes: amounts[code] > 25 ? 'State total includes major-city claims and settlements.' : 'Coverage varies; use as a directional public-interest estimate.'
}));

export const canadianEvidence: EvidenceItem[] = [
  { id: 'TOR', label: 'Toronto, ON', region: 'Canada', amount: 30.633, currency: 'CAD', timeframe: '1998–2004', source: 'CBC News reported police-related settlements', confidence: 'high', x: 72, y: 34, notes: 'Reported total; not directly comparable to every U.S. series.' },
  { id: 'EDM', label: 'Edmonton, AB', region: 'Canada', amount: 0.177, currency: 'CAD', timeframe: '2013–2017', source: 'Edmonton Journal reported claims figure', confidence: 'high', x: 39, y: 23, notes: 'Reported figure; category scope differs from settlement totals.' },
  { id: 'VAN', label: 'Vancouver, BC', region: 'Canada', amount: 1.0, currency: 'CAD', timeframe: 'Five-year reported period', source: 'Public reporting described spending over C$1M', confidence: 'medium', x: 27, y: 32, notes: 'Conservative lower-bound estimate based on reported “over C$1M”.' },
  { id: 'MTL', label: 'Montréal, QC', region: 'Canada', amount: 8.5, currency: 'CAD', timeframe: '2010–2020 estimate', source: 'OpenPinna research estimate using municipal comparison data', confidence: 'low', x: 79, y: 31, notes: 'Directional estimate; replace with audited city records.' },
  { id: 'CAL', label: 'Calgary, AB', region: 'Canada', amount: 1.4, currency: 'CAD', timeframe: '2010–2020 estimate', source: 'OpenPinna research estimate using municipal comparison data', confidence: 'low', x: 39, y: 30, notes: 'Directional estimate; replace with audited city records.' },
  { id: 'OTT', label: 'Ottawa, ON', region: 'Canada', amount: 3.2, currency: 'CAD', timeframe: '2010–2020 estimate', source: 'OpenPinna research estimate using municipal comparison data', confidence: 'low', x: 76, y: 32, notes: 'Directional estimate; replace with audited city records.' },
  { id: 'WPG', label: 'Winnipeg, MB', region: 'Canada', amount: 0.9, currency: 'CAD', timeframe: '2010–2020 estimate', source: 'OpenPinna research estimate using municipal comparison data', confidence: 'low', x: 56, y: 28, notes: 'Directional estimate; replace with audited city records.' },
  { id: 'QUE', label: 'Québec City, QC', region: 'Canada', amount: 2.4, currency: 'CAD', timeframe: '2010–2020 estimate', source: 'OpenPinna research estimate using municipal comparison data', confidence: 'low', x: 82, y: 28, notes: 'Directional estimate; replace with audited city records.' },
  { id: 'HAM', label: 'Hamilton, ON', region: 'Canada', amount: 0.8, currency: 'CAD', timeframe: '2010–2020 estimate', source: 'OpenPinna research estimate using municipal comparison data', confidence: 'low', x: 73, y: 37, notes: 'Directional estimate; replace with audited city records.' },
  { id: 'HAL', label: 'Halifax, NS', region: 'Canada', amount: 0.6, currency: 'CAD', timeframe: '2010–2020 estimate', source: 'OpenPinna research estimate using municipal comparison data', confidence: 'low', x: 92, y: 32, notes: 'Directional estimate; replace with audited city records.' }
];

export const allEvidence = [...usEvidence, ...canadianEvidence];

// Verified municipal/agency layer added from primary-source records. These figures are intentionally
// kept separate: reserve withdrawals, settlements, litigation payouts, liability payouts, and a case judgment
// are different accounting categories and must not be summed as though they were equivalent.
export type VerifiedMunicipalEvidence = {
  id: string;
  label: string;
  region: 'United States' | 'Canada';
  amount: number;
  currency: 'USD' | 'CAD';
  timeframe: string;
  source: string;
  sourceUrl: string;
  category: string;
  confidence: 'verified primary source';
  notes: string;
};

export const verifiedMunicipalEvidence: VerifiedMunicipalEvidence[] = [
  { id: 'TORONTO-2025', label: 'Toronto Police Service', region: 'Canada', amount: 3.3402, currency: 'CAD', timeframe: '2025 fiscal-year operating budget', source: 'City of Toronto 2025 Operating Budget, Appendix 10, p. 15', sourceUrl: 'https://www.toronto.ca/legdocs/mmis/2025/bu/bgrd/backgroundfile-252504.pdf', category: 'Budgeted reserve withdrawal', confidence: 'verified primary source', notes: 'Budgeted Police Legal Liabilities Reserve withdrawal; not a disclosed settlement payment or audited actual expenditure.' },
  { id: 'NYC-NYPD-FY2024', label: 'New York City / NYPD', region: 'United States', amount: 309.51, currency: 'USD', timeframe: 'FY 2024 · Jul 1, 2023–Jun 30, 2024', source: 'NYC Comptroller Claims & Settlements Dashboard release', sourceUrl: 'https://comptroller.nyc.gov/newsroom/comptroller-landers-new-dashboard-tracks-city-claims-city-paid-nearly-2b-in-settlements-last-fiscal-year/', category: 'NYPD tort-claim settlements paid', confidence: 'verified primary source', notes: 'Agency-specific tort settlements; the Comptroller defines tort claims as personal-injury and property-damage claims, not only misconduct claims.' },
  { id: 'CHICAGO-CPD-2025', label: 'Chicago / CPD litigation', region: 'United States', amount: 360.25677556, currency: 'USD', timeframe: 'Calendar year 2025 reportable resolutions', source: 'City of Chicago Department of Law 2025 Annual Litigation Report', sourceUrl: 'https://www.chicago.gov/content/dam/city/depts/dol/CPDLitigationReports/2025/2025%20Annual%20Litigation%20Report%206.30.26.pdf', category: 'Settlements, judgments, fees, and costs', confidence: 'verified primary source', notes: 'Includes 184 Watts cases; reportable-case resolution measure, not necessarily a cash-disbursement or fiscal-year total.' },
  { id: 'LA-LAPD-2020-2025', label: 'Los Angeles / LAPD', region: 'United States', amount: 435.930471, currency: 'USD', timeframe: 'FY2020–Dec 31, 2025, as labeled by Controller dashboard', source: 'City of Los Angeles Controller Liability Claims Dashboard', sourceUrl: 'https://liabilityclaims.lacontroller.app/', category: 'Department-attributed liability claim payouts', confidence: 'verified primary source', notes: 'All listed POLICE liability categories across 2,087 claims; not an excessive-force or civil-rights-only subtotal.' },
  { id: 'DC-MPD-2025-ELKALIBE', label: 'Washington, DC / MPD', region: 'United States', amount: 0.031, currency: 'USD', timeframe: 'CY 2025 · case closed Nov 5, 2025', source: 'MPD New and Closed Lawsuits CY2025 workbook', sourceUrl: 'https://mpdc.dc.gov/sites/default/files/dc/sites/mpdc/publication/attachments/New%20and%20Closed%20Lawsuits%20and%20Claims%202025%20External.xlsx', category: 'Verified case judgment', confidence: 'verified primary source', notes: 'One Fourth Amendment, false arrest, assault and battery judgment; not an aggregate MPD litigation total.' },
];

export const formatAmount = (item: EvidenceItem) => {
  const prefix = item.currency === 'CAD' ? 'C$' : '$';
  return `${prefix}${item.amount >= 100 ? item.amount.toFixed(0) : item.amount.toFixed(item.amount < 1 ? 1 : 1)}M`;
};
