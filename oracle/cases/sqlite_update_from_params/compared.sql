update posts set views = views + 1 from users u where u.id = posts.user_id and u.id = :id returning posts.id, posts.views
