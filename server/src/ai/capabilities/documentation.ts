interface DocumentationEntry {
  title: string
  url: string
  keywords: string[]
  summary: string
}

const documentation: DocumentationEntry[] = [
  {
    title: 'Prisma relations',
    url: 'https://www.prisma.io/docs/orm/prisma-schema/data-model/relations',
    keywords: ['relation', 'relationship', 'one-to-one', 'one-to-many', 'many-to-many', 'foreign key', 'junction', 'cardinality'],
    summary: 'Prisma relations connect models. Relation fields describe the object-level connection, while relation scalar fields store foreign keys for relational databases. One-to-one, one-to-many, and many-to-many designs have different cardinality and uniqueness requirements.',
  },
  {
    title: 'Prisma indexes and constraints',
    url: 'https://www.prisma.io/docs/orm/prisma-schema/data-model/indexes',
    keywords: ['index', 'indexes', 'unique', 'uniqueness', 'constraint', 'primary key', 'composite'],
    summary: 'Prisma supports unique and non-unique indexes, including compound constraints. Add indexes to support a known query or uniqueness rule; primary keys and unique constraints already provide uniqueness and should not be duplicated with redundant indexes.',
  },
  {
    title: 'Prisma models',
    url: 'https://www.prisma.io/docs/orm/prisma-schema/data-model/models',
    keywords: ['model', 'field', 'scalar', 'type', 'enum', 'schema', 'identifier', 'primary key'],
    summary: 'Prisma models describe application data with fields and scalar or enum types. A model should have a unique identifier for reliable record operations, and field types and attributes must match the intended data and constraints.',
  },
  {
    title: 'Database normalization (Microsoft Learn, archived)',
    url: 'https://learn.microsoft.com/en-us/previous-versions/troubleshoot/microsoft-365/microsoft-365-apps/access/database-normalization-description',
    keywords: ['normalization', 'normalize', 'redundancy', 'redundant data', 'repeating groups', 'database design', 'best practices', 'first normal form', 'third normal form'],
    summary: 'Normalization organizes related facts into tables to reduce repeated data and inconsistent dependencies. Give each set of related data a key and represent repeating groups as related rows rather than adding repeated columns. Normalization can add tables, so explain integrity trade-offs rather than treating maximum normalization as a goal by itself.',
  },
  {
    title: 'PostgreSQL constraints',
    url: 'https://www.postgresql.org/docs/current/ddl-constraints.html',
    keywords: ['postgres', 'postgresql', 'foreign key', 'check', 'unique', 'constraint', 'referential integrity', 'nullable'],
    summary: 'Database constraints enforce data integrity. Primary keys identify rows, unique constraints prevent duplicate values, foreign keys preserve referential integrity, and check constraints enforce predicates. Foreign-key indexes can help joins and deletes but are not automatically implied in every design.',
  },
  {
    title: 'PostgreSQL indexes',
    url: 'https://www.postgresql.org/docs/current/indexes.html',
    keywords: ['index design', 'indexes', 'index', 'best practices', 'query performance', 'query workload', 'filtering', 'sorting', 'index usage', 'database design'],
    summary: 'Indexes can speed up row retrieval, but they add overhead to the database and should be used sensibly. Base index recommendations on expected query patterns and workload, and review actual index usage instead of indexing every field.',
  },
  {
    title: 'Prisma schema reference',
    url: 'https://www.prisma.io/docs/orm/reference/prisma-schema-reference',
    keywords: ['datasource', 'generator', 'native type', 'scalar type', 'schema reference', 'default', 'autoincrement', 'uuid', 'cuid'],
    summary: 'The Prisma schema reference documents supported schema blocks, scalar types, field attributes, defaults, and provider-specific options. Verify provider-specific features against the configured database before relying on them.',
  },
]

function tokenize(value: string): string[] {
  return value.toLowerCase().match(/[a-z0-9]+/g) ?? []
}

function scoreEntry(queryTokens: Set<string>, entry: DocumentationEntry): number {
  return entry.keywords.reduce((score, keyword) => {
    const keywordTokens = tokenize(keyword)
    return score + (keywordTokens.length > 0 && keywordTokens.every((token) => queryTokens.has(token)) ? 1 : 0)
  }, 0)
}

export interface RetrievedDocumentation {
  title: string
  summary: string
}

export function findRelevantDocumentation(query: string): RetrievedDocumentation[] {
  const queryTokens = new Set(tokenize(query))
  const ranked = documentation
    .map((entry, index) => ({ entry, index, score: scoreEntry(queryTokens, entry) }))
    .filter(({ score }) => score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, 3)
    .map(({ entry }) => entry)

  const selected = ranked.length > 0
    ? ranked
    : documentation.slice(0, 2)

  return selected.map(({ title, summary }) => ({ title, summary }))
}
