select id, array_agg(tags) as tag_sets from posts group by id
