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

Every string and character literal in the snippet becomes a row of
one-byte cells; the row for a string literal ends with its terminating NUL.
When a literal is assigned to a named variable (`char* s = "Bonjour";`), the
diagram also draws a pointer slot underneath, connected to the first byte by
an arrow, and labels it with that name.

Successive writes to the same indexed storage are honoured, so the second
example above draws `obj.s[0] = 'B'`, `'o'`, `'n'`, `'\n'` as one contiguous
4-byte row labelled `obj.s[]`, not four isolated cells:

```
     ------------------
     | B | o | n | \n |
     ------------------
          obj.s[]
```

The component understands exactly this subset of C: string and character
literals (including `\n`, `\t`, `\0`, `\xhh` and octal escapes), the name an
identifier — or dotted member like `obj.s` — was initialised with, and
consecutive indexed writes such as `obj.s[i] = 'c'`, which are merged into a
single contiguous block. Comments and preprocessor directives are skipped,
and other statements are ignored.

Attributes:

| Attribute        | Meaning                                        | Default |
| ---------------- | ---------------------------------------------- | ------- |
| `data-code`      | The C snippet to diagram.                      | —       |
| `address-base`   | First fake address shown in pointer slots (`0x...`). | `0x1000` |
| `address-stride` | Gap between successive literal addresses (`0x...`). | `0x40`  |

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




