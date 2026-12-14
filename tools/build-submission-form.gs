// Paste into https://script.google.com (New project), then click Run.
// Creates the Microsphere submission form in your Google Drive and logs its links.
// Google does not allow scripts to add "File upload" questions; add those by hand afterwards.
function buildMicrosphereForm() {
  var f = FormApp.create('Microsphere: Manuscript Submission');
  f.setTitle('Microsphere: Manuscript Submission')
   .setDescription('Microsphere (E-ISSN 2583-5327) is an open-access, double-blind peer-reviewed journal. ' +
     'There is no submission fee, and the article processing charge is waived for all accepted manuscripts until July 2027. ' +
     'Please prepare your files in accordance with the Guide for Authors before submitting.')
   .setCollectEmail(true)
   .setConfirmationMessage('Thank you. Your manuscript has been received, and the editorial office will contact the corresponding author in due course.');
  f.addTextItem().setTitle('Corresponding author: full name').setRequired(true);
  f.addTextItem().setTitle('Corresponding author: affiliation').setRequired(true);
  f.addTextItem().setTitle('Corresponding author: ORCID iD').setHelpText('Optional, e.g. 0000-0002-1825-0097');
  f.addTextItem().setTitle('Manuscript title').setRequired(true);
  f.addListItem().setTitle('Article type').setChoiceValues(['Research article','Review','Short communication','Methods']).setRequired(true);
  f.addParagraphTextItem().setTitle('All authors and their affiliations').setHelpText('In the order they should appear on the published article.').setRequired(true);
  f.addParagraphTextItem().setTitle('Abstract').setHelpText('Up to 250 words.').setRequired(true);
  f.addTextItem().setTitle('Keywords').setHelpText('Four to six keywords, separated by commas.').setRequired(true);
  f.addParagraphTextItem().setTitle('Suggested reviewers').setHelpText('Optional. Name, affiliation and email of up to three potential reviewers.');
  f.addCheckboxItem().setTitle('Declarations')
   .setChoiceValues([
     'All authors have read and approved the submitted version.',
     'The work has not been published previously and is not under consideration elsewhere.',
     'Statements on funding, competing interests and data availability are included in the manuscript.'])
   .setValidation(FormApp.createCheckboxValidation().requireSelectAtLeast(3).build())
   .setRequired(true);
  Logger.log('PUBLIC LINK (send this to Claude): ' + f.getPublishedUrl());
  Logger.log('EDIT LINK (for you, to add the file upload questions): ' + f.getEditUrl());
}
