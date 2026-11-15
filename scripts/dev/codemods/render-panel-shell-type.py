import re,sys
write='--write' in sys.argv
files=['src/app/listPanelBodies.tsx']+['src/components/panels/%s.tsx'%n for n in ['RawPanel','DatePanel','UtilityPanel','EvalPanel','BrowserPanel']]
pat=re.compile(r"renderPanelShell: \(\n(?:    [^\n]*\n)+?  \) => ReactNode\n")
for f in files:
    s=open(f).read()
    s,n=pat.subn("renderPanelShell: RenderPanelShell\n",s)
    uses=len(re.findall(r"RenderPanelShellOptions",s))
    s=re.sub(r"import type \{ RenderPanelShellOptions \} from '([^']*renderPanelShell)'",
             lambda m:"import type { RenderPanelShell%s } from '%s'"%(", RenderPanelShellOptions" if uses>1 else "",m.group(1)),s)
    print(f,n,uses)
    if write: open(f,'w').write(s)
