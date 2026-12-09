# Roadmap

Every task of Project Atlas. Drag a card to change its status.

```gitquire-view
view: board
filter: type = task
group: status
```

## All tasks by due date

```gitquire-view
view: table
filter: type = task
columns: status, owner, due
sort: due
```
