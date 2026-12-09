update posts set views = views + 1 from users u where u.id = posts.user_id and posts.user_id = :id returning posts.id
