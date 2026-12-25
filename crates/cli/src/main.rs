use std::process::ExitCode;
use std::time::Instant;

use engine::{Explorer, Limits, Outcome};
use raft::{json, presets, Bounds, Config, Properties, Property, Raft, Reductions, Rule, Rules};

const USAGE: &str = "\
Usage: contre-exemple <command> [options]

Commands:
  check   explore one configuration and print the verdict
  table   shortest scenario for every rule and every property, in JSON
  widen   check that wider bounds give no shorter scenario
  rules   list the rules and their preset bounds, in JSON

Options for check:
  --strike a,b      rules to strike out, by name (see `rules`)
  --goal x          data (default), all, none, or the name of a property
  --servers n  --terms n  --commands n  --changes n
  --appends n  --restarts n  --duplicates n
                    bounds; the default depends on the rules struck out
  --no-symmetry     explore renamed copies of a state separately
  --no-sweep        keep messages that can no longer change anything
  --max-states n    give up after n distinct states (default 50000000)
  --max-mb n        give up beyond n megabytes (default 1500)
  --json            print the whole report, scenario included";

fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let (command, options) = match arguments.split_first() {
        Some((command, options)) => (command.as_str(), options),
        None => ("", &[][..]),
    };
    let result = match command {
        "check" => check(options),
        "table" => table(),
        "widen" => widen(),
        "rules" => {
            println!("{}", json::regulation());
            Ok(())
        }
        _ => Err(USAGE.to_string()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}

const LIMITS: Limits = Limits { states: 50_000_000, bytes: 1500 << 20, depth: None };

fn explore(config: Config, limits: Limits) -> Result<Explorer<Raft>, String> {
    let mut explorer = Explorer::new(Raft::new(config)?, limits);
    explorer.finish();
    Ok(explorer)
}

fn check(options: &[String]) -> Result<(), String> {
    let mut struck = Rules::default();
    let mut goals = Properties::DATA;
    let mut reductions = Reductions::FULL;
    let mut limits = LIMITS;
    let mut in_json = false;
    let mut chosen_bounds = Vec::new();

    let mut options = options.iter();
    while let Some(option) = options.next() {
        let mut value = || options.next().ok_or(format!("{option} needs a value"));
        match option.as_str() {
            "--no-symmetry" => reductions.symmetry = false,
            "--no-sweep" => reductions.sweep = false,
            "--json" => in_json = true,
            "--strike" => {
                for name in value()?.split(',') {
                    struck = struck.with(Rule::from_name(name).ok_or(format!("unknown rule: {name}"))?);
                }
            }
            "--goal" => {
                goals = match value()?.as_str() {
                    "data" => Properties::DATA,
                    "all" => Properties::ALL,
                    "none" => Properties::NONE,
                    name => Properties::only(
                        Property::from_name(name).ok_or(format!("unknown property: {name}"))?,
                    ),
                }
            }
            _ => {
                let number = value()?.parse::<usize>().map_err(|error| format!("{option}: {error}"))?;
                match option.as_str() {
                    "--max-states" => limits.states = number,
                    "--max-mb" => limits.bytes = number << 20,
                    _ => chosen_bounds.push((option.clone(), number)),
                }
            }
        }
    }

    let mut bounds = presets::bounds_for_all(struck);
    for (option, number) in chosen_bounds {
        let field = field_of(&mut bounds, option.trim_start_matches("--"))
            .ok_or(format!("unknown option: {option}"))?;
        *field = u8::try_from(number).map_err(|error| format!("{option}: {error}"))?;
    }

    let start = Instant::now();
    let explorer = explore(Config { bounds, struck, goals, reductions }, limits)?;
    let seconds = start.elapsed().as_secs_f64();
    if in_json {
        println!("{}", json::report(&explorer));
        return Ok(());
    }
    let progress = explorer.progress();
    println!("{}", verdict(&explorer));
    println!(
        "{} distinct states, {} transitions, {:.2} s, {:.0} states/s, {} MB",
        progress.states,
        progress.transitions,
        seconds,
        progress.states as f64 / seconds,
        progress.bytes >> 20,
    );
    Ok(())
}

fn field_of<'a>(bounds: &'a mut Bounds, name: &str) -> Option<&'a mut u8> {
    Some(match name {
        "servers" => &mut bounds.servers,
        "terms" => &mut bounds.terms,
        "commands" => &mut bounds.commands,
        "changes" => &mut bounds.changes,
        "appends" => &mut bounds.appends,
        "restarts" => &mut bounds.restarts,
        "duplicates" => &mut bounds.duplicates,
        _ => return None,
    })
}

fn verdict(explorer: &Explorer<Raft>) -> String {
    match explorer.outcome() {
        Some(Outcome::Holds) => "holds: every reachable state was visited".into(),
        Some(Outcome::Broken { property, scenario }) => {
            format!("broken: {} after {} steps", Property::ALL[*property].name(), scenario.ranks.len())
        }
        Some(Outcome::Unfinished { reason, depth }) => {
            format!("unfinished ({reason:?}): nothing breaks within {depth} steps")
        }
        None => "running".into(),
    }
}

/// Length of the shortest scenario, or `None` when the property holds.
fn shortest(
    bounds: Bounds,
    struck: Rules,
    goals: Properties,
) -> Result<(Option<usize>, Explorer<Raft>), String> {
    let explorer = explore(Config { bounds, struck, goals, reductions: Reductions::FULL }, LIMITS)?;
    match explorer.outcome() {
        Some(Outcome::Holds) => Ok((None, explorer)),
        Some(Outcome::Broken { scenario, .. }) => Ok((Some(scenario.ranks.len()), explorer)),
        _ => Err(format!("{bounds:?} does not fit in memory")),
    }
}

fn table() -> Result<(), String> {
    println!("[");
    let struck_sets =
        std::iter::once(Rules::default()).chain(Rule::ALL.map(|rule| Rules::default().with(rule)));
    for (k, struck) in struck_sets.enumerate() {
        let bounds = presets::bounds_for_all(struck);
        let (length, explorer) = shortest(bounds, struck, Properties::DATA)?;
        let mut each = Vec::new();
        for property in Property::ALL {
            let (length, _) = shortest(bounds, struck, Properties::only(property))?;
            each.push(format!(r#""{}":{}"#, property.name(), number_or_null(length)));
        }
        let (_, whole) = shortest(bounds, struck, Properties::NONE)?;
        println!(
            r#"{}{{"struck":{},"bounds":{},"length":{},"states":{},"reachable":{},"properties":{{{}}}}}"#,
            if k == 0 { "" } else { "," },
            struck.iter().next().map_or("null".into(), |rule| format!("\"{}\"", rule.name())),
            json::bounds(&bounds),
            number_or_null(length),
            explorer.progress().states,
            whole.progress().states,
            each.join(","),
        );
    }
    println!("]");
    Ok(())
}

fn number_or_null(value: Option<usize>) -> String {
    value.map_or("null".into(), |value| value.to_string())
}

/// Raises each bound of each preset by one, alone, and compares the lengths.
fn widen() -> Result<(), String> {
    const FIELDS: [&str; 7] =
        ["servers", "terms", "commands", "changes", "appends", "restarts", "duplicates"];
    let mut shorter = 0;
    for rule in Rule::ALL {
        let struck = Rules::default().with(rule);
        let preset = presets::bounds_for(rule);
        let (length, _) = shortest(preset, struck, Properties::DATA)?;
        print!("{:<18} {:>4} ", rule.name(), length.map_or("-".into(), |length| length.to_string()));
        for field in FIELDS {
            let mut bounds = preset;
            *field_of(&mut bounds, field).expect("the field exists") += 1;
            if bounds.check().is_err() {
                print!(" {field}:n/a");
                continue;
            }
            // Only scenarios shorter than the known one matter.
            let depth = length.map(|length| length as u32 - 1);
            let config = Config { bounds, struck, goals: Properties::DATA, reductions: Reductions::FULL };
            let explorer = explore(config, Limits { depth, ..LIMITS })?;
            match explorer.outcome() {
                Some(Outcome::Broken { scenario, .. }) => {
                    shorter += 1;
                    print!(" {field}:SHORTER({})", scenario.ranks.len());
                }
                Some(Outcome::Unfinished { depth: reached, .. }) if Some(*reached) != depth => {
                    print!(" {field}:checked-to-{reached}");
                }
                _ => print!(" {field}:same"),
            }
        }
        println!();
    }
    if shorter > 0 {
        Err(format!("{shorter} presets hide a shorter scenario"))
    } else {
        Ok(())
    }
}
