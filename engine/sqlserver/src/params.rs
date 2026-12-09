//! Which parameters the caller may pass null for, which SQL Server's deduction does not say: by
//! the rules of the other databases, one cast to `nullable(…)`, which the analysis reads, and one
//! written whole to a column that takes NULL, in an INSERT's VALUES or an UPDATE's SET. A test for
//! NULL (`:p is null`) or a fallback (`coalesce(:p, …)`) takes none on its own. One more is SQL
//! Server's own: a parameter read into a variable, which a batch does to read a value twice, whose
//! variable a null test then reads (`declare @n nvarchar(100) = @name; … where @n is null or …`).

use crate::api::Scope;
use crate::host::{as_str, Host, Lazy};
use reylo_engine_core::host::as_bool;
use serde_json::{json, Value};
use sqlparser::ast::{AssignmentTarget, DeclareAssignment, Expr, SelectItem, Set, SetExpr, Statement, TableFactor, TableObject, Visit, Visitor};
use std::collections::{HashMap, HashSet};
use std::ops::ControlFlow;

/// Each column of the table `@P1` names, and whether it takes NULL, for a user table of this
/// database alone. A view's columns are left out: whether one takes NULL is the base table's, which
/// a column of an outer join's side reports as nullable all the same. A name with a database part
/// has an object id of that database's.
pub const TABLE_COLUMNS: &str = "select c.name, c.is_nullable from sys.columns c where c.object_id = object_id(@P1) and parsename(@P1, 3) is null and parsename(@P1, 4) is null and objectproperty(c.object_id, 'IsUserTable') = 1";

/// The columns of the table a statement writes, each by name with whether it takes NULL.
#[derive(Debug, Clone, Default)]
pub struct Columns {
    pub nullable: HashMap<String, bool>,
}

fn written_table(statement: &Statement) -> Option<String> {
    match statement {
        Statement::Insert(i) => match &i.table {
            TableObject::TableName(name) => Some(name.to_string()),
            _ => None,
        },
        Statement::Update(u) => match &u.table.relation {
            TableFactor::Table { name, args: None, .. } if u.table.joins.is_empty() && u.from.is_none() => Some(name.to_string()),
            _ => None,
        },
        _ => None,
    }
}

/// The columns of the table an INSERT or an UPDATE writes, asked where the statement is one.
pub fn columns(statement: &Statement, host: &Host) -> Lazy<Columns> {
    let Some(table) = written_table(statement) else { return Some(Columns::default()) };
    let rows = match host.query(TABLE_COLUMNS, vec![json!(table)], Scope::Statement)? {
        Ok(rows) => rows,
        Err(_) => return Some(Columns::default()),
    };
    let nullable = rows.iter().filter_map(|r| Some((r.first().and_then(as_str)?.to_string(), r.get(1).and_then(as_bool).or_else(|| r.get(1).and_then(Value::as_i64).map(|n| n != 0))?))).collect();
    Some(Columns { nullable })
}

/// The parameter a placeholder of the rewritten statement is, by the name the rewrite gave it
/// (`@p_2` is the second of `order`).
fn param<'a>(e: &Expr, order: &'a [String]) -> Option<&'a String> {
    match e {
        Expr::Nested(inner) => param(inner, order),
        Expr::Identifier(i) => i.value.strip_prefix("@p_").and_then(|n| n.parse::<usize>().ok()).and_then(|n| order.get(n.checked_sub(1)?)),
        _ => None,
    }
}

/// The parameters the caller may pass null for, by name.
pub fn nullable(statement: &Statement, order: &[String], columns: Option<&Columns>) -> HashSet<String> {
    let mut out: HashSet<String> = HashSet::new();
    let Some(columns) = columns else { return out };
    let takes_null = |column: &str| columns.nullable.iter().any(|(c, n)| *n && c == column);
    match statement {
        Statement::Insert(i) => {
            if let Some(SetExpr::Values(v)) = i.source.as_deref().map(|s| s.body.as_ref()) {
                for row in &v.rows {
                    for (column, value) in i.columns.iter().zip(&row.content) {
                        let column = column.0.last().map(|p| p.to_string().trim_matches(|c| c == '[' || c == ']').to_string()).unwrap_or_default();
                        if let Some(p) = param(value, order) {
                            if takes_null(&column) {
                                out.insert(p.clone());
                            }
                        }
                    }
                }
            }
        }
        Statement::Update(u) => {
            for a in &u.assignments {
                let AssignmentTarget::ColumnName(column) = &a.target else { continue };
                let column = column.0.last().map(|p| p.to_string().trim_matches(|c| c == '[' || c == ']').to_string()).unwrap_or_default();
                if let Some(p) = param(&a.value, order) {
                    if takes_null(&column) {
                        out.insert(p.clone());
                    }
                }
            }
        }
        _ => {}
    }
    out
}

/// The parameters a batch reads into a variable that a null test then reads, by name: the
/// optional filter's shape, where NULL stands for "no filter". A variable qualifies where it is
/// declared holding the parameter whole and never assigned again, or declared with no value and
/// assigned the parameter whole by every `set` or `select` that assigns it; so the variable holds
/// the parameter's value, NULL included, wherever the batch reads it. Any other assignment leaves
/// the variable's value another expression's, and the parameter's nullability as it was. A
/// parameter read into a variable that no null test reads stays as its uses type it.
pub fn nullable_through_variables(statements: &[&Statement], order: &[String]) -> HashSet<String> {
    // Each variable declared, by lowercase name: the parameter it is declared with, or None for
    // none, or nothing where a declaration gives it another value or declares it a second time.
    let mut declared: HashMap<String, Option<Option<String>>> = HashMap::new();
    // Each variable's later assignments, by `set` or `select`, as the parameter each assigns whole.
    let mut assigned: HashMap<String, Vec<Option<String>>> = HashMap::new();
    let whole = |e: &Expr| param(e, order).cloned();
    for statement in statements {
        match statement {
            Statement::Declare { stmts } => {
                for d in stmts {
                    let [name] = d.names.as_slice() else { continue };
                    let held = match &d.assignment {
                        None => Some(None),
                        Some(DeclareAssignment::Expr(e) | DeclareAssignment::MsSqlAssignment(e)) => whole(e).map(Some),
                        Some(_) => None,
                    };
                    declared.entry(name.value.to_ascii_lowercase()).and_modify(|h| *h = None).or_insert(held);
                }
            }
            Statement::Set(Set::SingleAssignment { variable, values, .. }) => {
                if let ([value], [part]) = (values.as_slice(), variable.0.as_slice()) {
                    if let Some(name) = part.as_ident().filter(|i| i.value.starts_with('@')) {
                        assigned.entry(name.value.to_ascii_lowercase()).or_default().push(whole(value));
                    }
                }
            }
            // `select @n = …, @m = …` assigns variables, each an item aliased by its variable.
            Statement::Query(q) => {
                if let SetExpr::Select(s) = q.body.as_ref() {
                    for item in &s.projection {
                        if let SelectItem::ExprWithAlias { expr, alias } = item {
                            if alias.value.starts_with('@') {
                                assigned.entry(alias.value.to_ascii_lowercase()).or_default().push(whole(expr));
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    let mut held: HashMap<String, String> = HashMap::new();
    for (name, initial) in declared {
        let later = assigned.get(&name).map(Vec::as_slice).unwrap_or_default();
        let parameter = match (initial, later) {
            (Some(Some(p)), []) => Some(p),
            (Some(None), [first, rest @ ..]) if first.is_some() && rest.iter().all(|p| p == first) => first.clone(),
            _ => None,
        };
        if let Some(p) = parameter {
            held.insert(name, p);
        }
    }
    if held.is_empty() { HashSet::new() } else { tested_for_null(statements, &held) }
}

/// The parameters of the variables in `held` (each by lowercase name) that a null test reads.
fn tested_for_null(statements: &[&Statement], held: &HashMap<String, String>) -> HashSet<String> {
    struct NullTests<'a> {
        held: &'a HashMap<String, String>,
        found: HashSet<String>,
    }
    impl Visitor for NullTests<'_> {
        type Break = ();

        fn pre_visit_expr(&mut self, expr: &Expr) -> ControlFlow<()> {
            if let Expr::IsNull(e) | Expr::IsNotNull(e) = expr {
                let mut e = e.as_ref();
                while let Expr::Nested(inner) = e {
                    e = inner;
                }
                if let Expr::Identifier(i) = e {
                    self.found.extend(self.held.get(&i.value.to_ascii_lowercase()).cloned());
                }
            }
            ControlFlow::Continue(())
        }
    }
    let mut tests = NullTests { held, found: HashSet::new() };
    for statement in statements {
        let _ = statement.visit(&mut tests);
    }
    tests.found
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlparser::dialect::MsSqlDialect;
    use sqlparser::parser::Parser;

    fn parse(sql: &str) -> Statement {
        Parser::parse_sql(&MsSqlDialect {}, sql).unwrap().pop().unwrap()
    }

    #[test]
    fn a_parameter_written_to_a_nullable_column() {
        let order: Vec<String> = ["a", "b", "c", "d"].iter().map(|s| s.to_string()).collect();
        // A test for NULL or a fallback takes none on its own, as on the other databases.
        let s = parse("select id from t where (@p_1 is null or x = 1) and y = isnull(@p_2, 0) and z = coalesce(@p_3, @p_4)");
        assert!(nullable(&s, &order, None).is_empty());
        let columns = Columns { nullable: [("note".to_string(), true), ("name".to_string(), false)].into_iter().collect() };
        let s = parse("insert into t (name, note) values (@p_1, @p_2)");
        assert_eq!(nullable(&s, &order, Some(&columns)), ["b".to_string()].into_iter().collect());
        let s = parse("update t set note = @p_1, name = @p_2 where id = @p_3");
        assert_eq!(nullable(&s, &order, Some(&columns)), ["a".to_string()].into_iter().collect());
    }

    #[test]
    fn a_parameter_read_into_a_variable_a_null_test_reads() {
        let order: Vec<String> = ["name", "other"].iter().map(|s| s.to_string()).collect();
        let through = |sql: &str| {
            let statements = crate::batch::parse(sql).unwrap();
            let all = crate::batch::flatten(&statements);
            let mut found: Vec<String> = nullable_through_variables(&all, &order).into_iter().collect();
            found.sort();
            found
        };
        // The optional filter, with the variable declared holding the parameter.
        assert_eq!(through("declare @n nvarchar(100) = @p_1; select id from t where @n is null or name = @n"), ["name"]);
        assert_eq!(through("declare @n nvarchar(100) = (@p_1)\nselect id from t where (@N) is not null and name = @n"), ["name"]);
        assert_eq!(through("declare @n nvarchar(100) = @p_1, @m int = 1; select id from t where @n is null or name = @n"), ["name"]);
        // Declared, then assigned the parameter by `set` or by `select`.
        assert_eq!(through("declare @n nvarchar(100); set @n = @p_1; select id from t where @n is null or name = @n"), ["name"]);
        assert_eq!(through("declare @n nvarchar(100); select @n = @p_1; select id from t where @n is null or name = @n"), ["name"]);
        // A variable no null test reads, a null test of the parameter itself, and a variable
        // holding another expression leave the parameter as it was.
        assert!(through("declare @n nvarchar(100) = @p_1; select id from t where name = @n").is_empty());
        assert!(through("select id from t where @p_1 is null or name = @p_2").is_empty());
        assert!(through("declare @n nvarchar(100) = upper(@p_1); select id from t where @n is null or name = @n").is_empty());
        assert!(through("declare @n nvarchar(100) = @p_1; set @n = 'x'; select id from t where @n is null or name = @n").is_empty());
        assert!(through("declare @n nvarchar(100); set @n = @p_1; set @n = @p_2; select id from t where @n is null").is_empty());
        assert!(through("declare @n nvarchar(100) = @p_1; select id from t where name is null or name = @n").is_empty());
    }
}
