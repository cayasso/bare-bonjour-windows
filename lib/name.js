// Windows names a service instance in full, as <name>.<type>.local, and
// sometimes with a trailing dot. Returns <name>, or null for another type.
exports.instanceOf = function instanceOf(fullname, type) {
  if (fullname.endsWith('.')) fullname = fullname.slice(0, -1)

  const suffix = '.' + type + '.local'

  if (fullname.length <= suffix.length) return null
  if (!fullname.toLowerCase().endsWith(suffix.toLowerCase())) return null

  return fullname.slice(0, -suffix.length)
}
