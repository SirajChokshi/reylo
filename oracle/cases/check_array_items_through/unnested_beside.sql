-- Beside another set-returning call, unnest is NULL in the rows the longer one goes on for.
select unnest(tags) as tag, unnest(loose) as loose from posts
