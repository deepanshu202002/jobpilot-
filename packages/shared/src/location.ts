export const INDIA_LOCATION_ALIASES = [
  'india',
  'bengaluru',
  'bangalore',
  'blr',
  'hyderabad',
  'secunderabad',
  'hyd',
  'chennai',
  'madras',
  'pune',
  'mumbai',
  'bombay',
  'navi mumbai',
  'thane',
  'delhi',
  'new delhi',
  'ncr',
  'delhi ncr',
  'gurugram',
  'gurgaon',
  'noida',
  'greater noida',
  'faridabad',
  'ghaziabad',
  'kolkata',
  'calcutta',
  'ahmedabad',
  'kochi',
  'cochin',
  'thiruvananthapuram',
  'trivandrum',
  'chandigarh',
  'jaipur',
  'indore',
  'coimbatore',
  'nagpur',
  'surat',
  'vadodara',
  'mysuru',
  'mysore',
  'karnataka',
  'telangana',
  'tamil nadu',
  'maharashtra',
  'haryana',
  'uttar pradesh',
  'west bengal',
  'kerala',
  'gujarat',
  'pan india',
  'pan-india',
  'anywhere in india',
] as const;

export const LOCATION_ALIASES: Record<string, readonly string[]> = {
  india: INDIA_LOCATION_ALIASES,
  bengaluru: ['bengaluru', 'bangalore', 'blr'],
  bangalore: ['bengaluru', 'bangalore', 'blr'],
  hyderabad: ['hyderabad', 'secunderabad', 'hyd'],
  chennai: ['chennai', 'madras'],
  'delhi ncr': [
    'delhi',
    'new delhi',
    'ncr',
    'gurugram',
    'gurgaon',
    'noida',
    'faridabad',
    'ghaziabad',
  ],
  delhi: ['delhi', 'new delhi', 'ncr', 'gurugram', 'gurgaon', 'noida'],
  ncr: ['delhi', 'new delhi', 'ncr', 'gurugram', 'gurgaon', 'noida'],
  gurugram: ['gurugram', 'gurgaon', 'ncr'],
  gurgaon: ['gurugram', 'gurgaon', 'ncr'],
  mumbai: ['mumbai', 'bombay', 'navi mumbai', 'thane'],
  kolkata: ['kolkata', 'calcutta'],
  'san francisco': ['san francisco', 'sf', 'bay area'],
  'new york': ['new york', 'nyc'],
  usa: [
    'usa',
    'united states',
    'u.s.',
    'san francisco',
    'new york',
    'seattle',
    'austin',
    'boston',
    'california',
    'texas',
  ],
  'united states': [
    'usa',
    'united states',
    'u.s.',
    'san francisco',
    'new york',
    'seattle',
    'austin',
    'boston',
    'california',
    'texas',
  ],
  uk: ['uk', 'united kingdom', 'london', 'manchester', 'edinburgh'],
  'united kingdom': ['uk', 'united kingdom', 'london', 'manchester', 'edinburgh'],
};

function termMatchesLocation(locLower: string, term: string): boolean {
  if (term.length <= 3) {
    const esc = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^a-z0-9])${esc}(?:$|[^a-z0-9])`, 'i').test(locLower);
  }
  return locLower.includes(term);
}

/**
 * Matches a job's location against comma-separated city/country tokens,
 * expanding aliases such as "India" -> Hyderabad, Chennai, Bengaluru, Pune, Mumbai, Delhi NCR, etc.
 */
export function matchesLocationFilter(
  jobLocation: string,
  jobRemote: boolean,
  filterText: string,
): boolean {
  const tokens = filterText
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) return true;
  const locLower = jobLocation.toLowerCase();
  return tokens.some((tok) => {
    if (tok === 'remote') return jobRemote || locLower.includes('remote');
    const expanded = LOCATION_ALIASES[tok] ?? [tok];
    return expanded.some((term) => termMatchesLocation(locLower, term));
  });
}
