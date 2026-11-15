import type ts from 'typescript'

export declare function parsedSource(fileName: string, source: string, kind: ts.ScriptKind): ts.SourceFile
export declare function unwrapExpression(node: ts.Node): ts.Node
