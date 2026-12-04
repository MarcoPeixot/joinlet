export const heldCookie = (header: string | undefined, name: string) =>
  header?.split(';').map(part => part.trim()).find(part => part.startsWith(`${name}=`))?.slice(name.length + 1);
