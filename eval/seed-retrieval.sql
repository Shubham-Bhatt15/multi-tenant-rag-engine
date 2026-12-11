BEGIN;

-- RE-runnable: cascades to users, documents, chunks
DELETE FROM organizations WHERE slug = 'bench-retrieval';

WITH o AS (
    INSERT INTO organizations (name, slug)
    VALUES ('bench-retrieval', 'bench-retrieval')
    RETURNING id
),
u AS (
    INSERT INTO users (org_id, email, password_hash, role)
    SELECT id, 'bench-retrieval@example.test', 'not-a-real-hash', 'admin' FROM o
    RETURNING id, org_id
),
d AS (
    INSERT INTO documents (org_id, uploaded_by, title, filename, mime_type, content_hash, min_role)
    SELECT u.org_id, u.id,
        'Bench doc ' || g.n,
        'bench-' || g.n  || '.txt',
        'text/plain',
        md5(g.n::text) || md5('doc' || g.n::text),
        (CASE WHEN g.n % 20=0 THEN 'viewer' ELSE 'admin' END)::user_role
    FROM u, generate_series(1,100) g(n)
    RETURNING id, org_id, min_role
)
INSERT INTO document_chunks
  (org_id, document_id, chunk_index, content, content_hash, min_role, embedding, embedding_model)
SELECT d.org_id, d.id, c.i,
       t.content,
       md5(t.content || d.id::text) || md5(c.i::text || d.id::text),
       d.min_role,
       v.vec,
       'bench-random'
FROM d
CROSS JOIN generate_series(0, 49) c(i)
CROSS JOIN LATERAL (
  SELECT (SELECT string_agg(w, ' ')
          FROM (SELECT (ARRAY['refund','invoice','policy','leave','security','audit',
                              'vendor','contract','salary','onboarding','travel','budget'])
                         [1 + floor(random() * 12)::int] AS w
                FROM generate_series(1, 10)
                WHERE c.i >= 0) x)
         || CASE WHEN c.i = 7 THEN ' quokka' ELSE '' END AS content
) t
CROSS JOIN LATERAL (
  SELECT (SELECT array_agg(random() - 0.5)
          FROM generate_series(1, 384) s
          WHERE c.i >= 0)::vector(384) AS vec
) v;

COMMIT