-- coalesce and ifnull of a parameter and a known value are that value's type, which the parameter takes; nullif of a parameter is that type, or NULL.
create table users (id integer primary key, name text not null);
insert into users values (1, 'Ada');
