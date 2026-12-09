update posts set views = views + 1 from users u where u.id = posts.user_id and u.name = :name returning posts.id
