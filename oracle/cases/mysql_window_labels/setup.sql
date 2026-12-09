-- MySQL prepares a CASE that returns an ENUM, and LAG and LEAD of one, as the ENUM itself, and LAG
-- and LEAD of a SET as the SET: the label, or the members, which the expression loses the labels
-- of. A CASE of SET columns alone is the SET too; one with a side of another type is a string.
create table users (id int primary key, role enum('admin', 'member', 'guest') not null, status enum('on', 'off'), perms set('read', 'write', 'admin') not null, bio varchar(20));
insert into users values (1, 'admin', 'on', 'read,admin', 'a'), (2, 'member', null, '', null), (3, 'guest', 'off', 'write', 'c');
create table posts (id int primary key, author_id int not null, kind enum('draft', 'published') not null);
insert into posts values (1, 1, 'draft'), (2, 1, 'published'), (3, 2, 'draft');
