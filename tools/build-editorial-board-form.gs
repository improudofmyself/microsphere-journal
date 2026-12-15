// Paste into https://script.google.com (New project), then click Run.
// Creates the Microsphere editorial board application form in your Google Drive and logs its links.
// Optional: to let applicants upload a CV file, add a "File upload" question by hand afterwards.
function buildEditorialBoardForm() {
  var f = FormApp.create('Microsphere: Editorial Board Application');
  f.setDescription('Microsphere (E-ISSN 2583-5327) welcomes expressions of interest from researchers wishing to serve on its Editorial Board. ' +
      'Applications are reviewed by the Editor-in-Chief, and successful applicants will be contacted by the editorial office.')
   .setCollectEmail(true)
   .setConfirmationMessage('Thank you for your interest in serving on the Editorial Board of Microsphere. Your application has been received and will be considered by the Chief Editors.');
  f.addTextItem().setTitle('Full name and title').setHelpText('For example, Dr. Jane Doe').setRequired(true);
  f.addTextItem().setTitle('Current position').setHelpText('For example, Assistant Professor').setRequired(true);
  f.addTextItem().setTitle('Department and institution').setRequired(true);
  f.addTextItem().setTitle('City and country').setRequired(true);
  f.addTextItem().setTitle('ORCID iD').setRequired(true);
  f.addTextItem().setTitle('Google Scholar or institutional profile link');
  f.addListItem().setTitle('Role of interest').setChoiceValues(['Editor','Reviewer','Either']).setRequired(true);
  f.addParagraphTextItem().setTitle('Areas of expertise').setHelpText('Keywords or a short description of your research areas.').setRequired(true);
  f.addParagraphTextItem().setTitle('Previous editorial or reviewing experience').setHelpText('Journals and roles, if any.');
  f.addParagraphTextItem().setTitle('Statement of interest').setHelpText('Up to 250 words on why you would like to join the Editorial Board.').setRequired(true);
  f.addTextItem().setTitle('Link to your CV').setHelpText('A shareable link, for example from Google Drive.').setRequired(true);
  f.addCheckboxItem().setTitle('Declaration')
   .setChoiceValues(['I confirm that the information provided is accurate, and I agree to be contacted by the Microsphere editorial office.'])
   .setRequired(true);
  Logger.log('PUBLIC LINK (send this to Claude): ' + f.getPublishedUrl());
  Logger.log('EDIT LINK (for you): ' + f.getEditUrl());
}
