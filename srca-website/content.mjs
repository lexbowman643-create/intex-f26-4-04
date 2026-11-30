export const programs = [
  { name: 'Education', tone: 'gold', description: 'Help more children take part in school and stay connected to opportunities to learn.' },
  { name: 'Basic human needs', tone: 'sea', description: 'Support everyday essentials such as clean water, sanitation and food.' },
  { name: 'Job creation', tone: 'leaf', description: 'Build pathways to paid work, practical experience and local enterprise.' },
];

export const articles = [
  { slug: 'supporting-learning', title: 'What it takes to stay in school', category: 'Education', tone: 'gold', summary: 'School access starts with the everyday needs that make attendance possible.', paragraphs: ['A child’s ability to attend school can depend on several things at once, including school costs, family circumstances and travel. Looking at those barriers together can help identify where support would do the most good.', 'For this draft, we are leaving space for SRCA to explain how its education work is organized and which details it can share publicly.'] },
  { slug: 'everyday-essentials', title: 'Why everyday essentials matter', category: 'Basic human needs', tone: 'sea', summary: 'Water, sanitation and food are foundations for health and participation.', paragraphs: ['Time spent securing basic supplies can take time away from school, work and caregiving. Access to essentials can change what a household is able to do in a day.', 'A future update can explain a specific SRCA project using approved information and photography.'] },
  { slug: 'pathways-to-work', title: 'Building pathways to local work', category: 'Job creation', tone: 'leaf', summary: 'Practical experience can help people build confidence and income.', paragraphs: ['Paid work can give people opportunities to build skills and see how a business operates. That experience can also help them decide whether starting an enterprise makes sense for them.', 'This draft can be replaced with a project update once SRCA has approved details to share.'] },
];

// Add only public, approved aggregates. Each row needs {value, label, period}.
export const impact = [];
