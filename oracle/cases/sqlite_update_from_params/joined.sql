update posts set views = views + 1 from users u join users v on v.id = u.id where u.id = posts.user_id and v.name = :name returning posts.id
