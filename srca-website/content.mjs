export const programs = [
  { name: 'Education', tone: 'gold', description: 'Help more children take part in school and stay connected to opportunities to learn.' },
  { name: 'Basic human needs', tone: 'sea', description: 'Support everyday essentials such as clean water, sanitation and food.' },
  { name: 'Job creation', tone: 'leaf', description: 'Build pathways to paid work, practical experience and local enterprise.' },
];

export const articles = [
  { slug: 'supporting-learning', title: 'What it takes to stay in school', category: 'Education', tone: 'gold', image: '/schoolhouse.jpg', imageAlt: 'School community in the Solomon Islands', summary: 'School access starts with the everyday needs that make attendance possible.', paragraphs: ['In the Solomon Islands, families pay school fees. SRCA helps children attend school by supporting fees from nursery through Form 7, the local equivalent of kindergarten through grade 12.', 'For families with no income, support can also include uniforms, books and school supplies. SRCA is an authorized provider of Church P-13 education funds and encourages both academic and spiritual growth through mentoring. The program supported 977 children and youth in school this year.'] },
  { slug: 'everyday-essentials', title: 'Why everyday essentials matter', category: 'Basic human needs', tone: 'sea', image: '/village-water.jpg', imageAlt: 'A resident collecting water from a village tap', summary: 'Water, sanitation and food are foundations for health and participation.', paragraphs: ['SRCA has built 105 WASH stations at members’ homes. Each station includes a water tank, toilet, shower and sink, providing safe water and sanitation for more than 450 people.', 'The organization also repairs and rebuilds homes for widows, older people and single parents, including reinforcing homes against cyclones and other disasters. Food support reaches 65 widows and single mothers who have no way to earn a living and no family able to help. Local SRCA crews carry out the building work, creating jobs in the process.'] },
  { slug: 'pathways-to-work', title: 'Building pathways to local work', category: 'Job creation', tone: 'leaf', image: '/agriculture.jpg', imageAlt: 'Students learning practical agriculture and farming skills', summary: 'Practical experience can help people build confidence and income.', paragraphs: ['SRCA employs 110 local people, all members of the Church, including many local priesthood leaders. The need for employment is significant: around 9,000 young Solomon Islanders enter the job market each year, while only about 2,100 formal jobs are created.', 'SRCA has provided more than 600 microloans to help people start small businesses. The experience showed that many borrowers had never held a job and that business funds were often redirected to family needs. The organization’s new approach is “a job first, then a business,” building work experience before someone takes on the risks of running an enterprise.', 'SRCA is developing two six-month business pilots: a café and shave-ice shop, and farming and gardens.'] },
];

// Public impact figures supplied in SR&C program data, November 2026.
export const impact = [
  { value: '977', label: 'children kept in school through school fees', period: 'November 2026' },
  { value: '105', label: 'WASH stations built at members’ homes', period: 'November 2026' },
  { value: '450+', label: 'people served with safe water and sanitation', period: 'November 2026' },
  { value: '110', label: 'local employees', period: 'November 2026' },
  { value: '65', label: 'widows and single mothers receiving food support', period: 'November 2026' },
  { value: '600+', label: 'microloans provided to start small businesses', period: 'November 2026' },
];

export const managedSections = [
  { slug: 'home-hero', path: '/', label: 'Home hero', title: 'Together We Rise.', summary: null, body: 'Supporting education, everyday essentials and pathways to work in the Solomon Islands.' },
  { slug: 'about-founder', path: '/about', label: 'About founder profile', title: 'Meet Corey Lindley.', summary: 'Corey Lindley', body: 'Corey brings more than 30 years of experience in direct selling, including senior leadership roles at Nu Skin Enterprises and doTERRA International. Earlier in his career, he worked at Deloitte. He holds a bachelor’s degree in accounting and a master’s degree in business administration.\n\nCorey and his wife helped establish SRCA while serving a mission in the Solomon Islands, building the association around needs they saw in local communities.', photo: true },
  { slug: 'historical-impact', path: '/#historical-impact', label: 'Historical impact figures', title: 'Historical results - November 2026', summary: null,
    body: impact.map(stat => stat.value).join('\n'), figures: impact },
];

export function historicalValues(body) {
  const values = String(body ?? '').split(/\r?\n/);
  return values.length === impact.length && values.every(value => /^\d{1,9}\+?$/.test(value)) ? values : null;
}
