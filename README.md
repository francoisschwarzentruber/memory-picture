# Memory picture

This repository contains a Web component that takes a small portion of C code like

```c
char* s = "Bonjour";
```

as the attribute `data-code`.

It then renders an SVG like

```
     -----------------------------
     | B | o | n | j | o | u | r |
     -----------------------------
      /|\
       |
       |
     ------
     |    |
     ------
        s
```


Here is another example of input:
```
struct string {
     int length;
     char* s;
}

struct string obj;
obj.length = 3;
obj.s = malloc(4);
obj.s[0] = 'B';
obj.s[1] = 'o';
obj.s[2] = 'n';
obj.s[3] = '\n';
```

produces

```
                      ------------------
                      | B | o | n | \n |
                      ------------------
                      /|\
                       |
                       |  
     -----------------------------
     |     3 |                   |
     -----------------------------
      /|\
       |
       |
     ----------------
     |              |
     ----------------
        s
```


Here is an example of an array:

```c
int a[3];
a[0] = 9;
a[1] = 80;
a[2] = 101;
```

produces

```
-------------------------------
|    9    |   80    |  101    |
-------------------------------
```


## Usage

```html
<script type="module" src="./memory-picture.js"></script>

<memory-picture data-code='char* s = "Bonjour";'></memory-picture>
```

Memory is drawn as rows of typed blocks whose widths are proportional to their
size: a `char` is a 1-byte block, an `int` a 4-byte block, and a pointer an
8-byte block holding the address it points to. Each cell shows its memory
address in light gray at the top, the value below it, and the variable name to
the left of the row. Pointers are drawn below their storage, connected to it by
an arrow.

Arrays own contiguous storage of their element type and are **not** pointers:
`int a[3]` is a row of three 4-byte int blocks, and `char s[8]` a row of eight
1-byte char blocks. An array decays to an 8-byte pointer only when it is passed
to a function call (`foo(a)`).

Structs lay their fields out as consecutive blocks, so the second example above
draws `obj` as a 4-byte `int` block holding `3` followed by an 8-byte pointer
block whose arrow points up at the 4 char bytes written through `obj.s`. Field
names (`.length`, `.s`) appear below their block whenever there is room.

The component understands this subset of C: scalar, pointer, array and struct
declarations; string and character literals (including `\n`, `\t`, `\0`, `\xhh`
and octal escapes); `malloc` (including `sizeof`); assignments to variables,
fields (`obj.length`, `s->length`) and elements (`a[i]`, `obj.s[i]`); taking the
address of a variable or element (`&a[1]`); and function calls, where array
arguments decay to pointers. Comments and preprocessor directives are skipped,
and other statements are ignored.

Attributes:

| Attribute        | Meaning                                        | Default |
| ---------------- | ---------------------------------------------- | ------- |
| `data-code`      | The C snippet to diagram.                      | —       |
| `address-base`   | First fake address assigned to an allocation (`0x...`). | `0x1000` |
| `address-stride` | Gap between successive allocation addresses (`0x...`). | `0x40`  |

The `code` property is a view onto `data-code`, so `el.code = "…"`,
`el.setAttribute("data-code", "…")` and the attribute are always in sync.

Styles are scoped to a shadow root, follow the surrounding theme, and switch
to a dark palette when the user prefers dark mode. Colours can be overridden
through the element's CSS custom properties (`--mp-memory-fill`,
`--mp-pointer-fill`, `--mp-text`, …).

## Development

```
npm test        # unit tests for the parser, layout and SVG builder
```

`test/harness.html` is a browser smoke test; serve the directory over HTTP
(the diagram lives in a shadow root, so `file://` blocks the module) and open
it, or drive it with headless Chrome. `index.html` is a demo page.




