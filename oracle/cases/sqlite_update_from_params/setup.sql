-- An UPDATE ... FROM compares a parameter with a column of the target or of a FROM table, and the parameter takes that column's type, as the same comparison does in a join.
create table users (id integer primary key, name text not null);
create table posts (id integer primary key, user_id integer not null, views integer not null default 0, title text);
insert into users values (1, 'Ada'), (2, 'Grace');
insert into posts (id, user_id, title) values (1, 1, 'Hello'), (2, 2, 'Again');
