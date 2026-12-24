// weapp.json 的 host 模块：应用用 host.call("add", …) 调用。
exports.add = ({ a, b }) => a + b
exports.fail = async () => {
  throw new Error('宿主拒绝')
}
exports.ping = (args, { send }) => send('pong', args)
