// Test-only structural lookup. The parser already ships with the Jest/Babel
// toolchain; no dependency is added to the PWA.
const {parse}=require('@babel/parser');

function classMethodSource(source,className,methodName){
    const ast=parse(source,{sourceType:'module'});
    const classes=ast.program.body.flatMap(node=>node.type==='ExportNamedDeclaration'||node.type==='ExportDefaultDeclaration'?[node.declaration]:[node]);
    const owner=classes.find(node=>node?.type==='ClassDeclaration'&&node.id?.name===className);
    const methods=owner?.body.body.filter(node=>node.type==='ClassMethod'&&!node.computed&&!node.static&&node.kind==='method'&&
        (node.key.name??node.key.value)===methodName)||[];
    if(methods.length!==1)throw Error('Expected exactly one '+className+'.'+methodName+' method');
    return source.slice(methods[0].start,methods[0].end);
}
module.exports={classMethodSource};
