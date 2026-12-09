select array_agg(tags) as tag_sets, array_agg(scores) as score_sets, array_agg(l) as label_sets, array_agg(loose) as loose_sets, array_agg(other) as other_sets from posts
