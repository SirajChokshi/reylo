select t.tag, s.score from posts p, unnest(p.tags) t(tag), unnest(p.scores) s(score)
