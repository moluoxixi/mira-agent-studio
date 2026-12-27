import { relative, resolve } from 'node:path'
import ts from 'typescript'

// A result field may share a name with a method on the same generated repository.
// Resolve its declaration and check the value is callable, including a captured method.
export function repositoryCallers(root: string, files: string[]) {
  const sources = files.map((file) => resolve(root, file)).sort()
  const program = ts.createProgram(sources, {
    noEmit: true,
    allowImportingTsExtensions: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
    lib: ['lib.es2024.d.ts'],
  })
  const checker = program.getTypeChecker()
  const callers = new Map<string, string[]>()
  for (const path of sources) {
    const file = program.getSourceFile(path)
    if (!file) throw new Error('Missing inventory input ' + path)
    const visit = (node: ts.Node) => {
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const field = ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression
        const symbol = checker.getSymbolAtLocation(field)
        const origin = symbol?.declarations?.[0]?.getSourceFile().fileName
        if (
          symbol &&
          origin?.endsWith('repository.generated.ts') &&
          checker.getTypeAtLocation(node).getCallSignatures().length
        ) {
          const key = relative(root, origin) + ':' + symbol.name
          const sites = callers.get(key) ?? []
          const line = file.getLineAndCharacterOfPosition(field.getStart(file)).line + 1
          sites.push(relative(root, path) + ':' + line)
          callers.set(key, sites)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
  }
  return callers
}
