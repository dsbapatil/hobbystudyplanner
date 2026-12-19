/** Back to the default prompt from code. */
export default defineAdminHandler(async () => {
  await removeCustomPrompt()
  return ok({ custom: null })
})
