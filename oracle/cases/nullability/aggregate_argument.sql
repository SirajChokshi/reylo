select array_agg(nickname) as nicks from users where nickname is not null
