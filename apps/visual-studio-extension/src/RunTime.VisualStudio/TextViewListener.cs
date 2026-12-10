using System.ComponentModel.Composition;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.Text.Editor;
using Microsoft.VisualStudio.Utilities;

namespace RunTime.VisualStudio
{
    [Export(typeof(IWpfTextViewCreationListener))]
    [ContentType("text")]
    [TextViewRole(PredefinedTextViewRoles.Editable)]
    internal sealed class TextViewListener : IWpfTextViewCreationListener
    {
        [Import]
        internal ITextDocumentFactoryService? TextDocumentFactoryService { get; set; }

        public void TextViewCreated(IWpfTextView textView)
        {
            if (TextDocumentFactoryService == null) return;
            if (!TextDocumentFactoryService.TryGetTextDocument(textView.TextDataModel.DocumentBuffer, out var doc))
                return;

            textView.GotAggregateFocus += (_, __) =>
            {
                RunTimePackage.Instance?.OnDocumentFocus(doc.FilePath);
            };
            textView.TextBuffer.Changed += (_, __) =>
            {
                RunTimePackage.Instance?.OnDocumentActivity(doc.FilePath, textView.TextDataModel.ContentType.TypeName);
            };
            doc.FileActionOccurred += (_, args) =>
            {
                if (args.FileActionType == FileActionTypes.ContentSavedToDisk)
                {
                    RunTimePackage.Instance?.OnDocumentActivity(doc.FilePath, textView.TextDataModel.ContentType.TypeName, forceHeartbeat: true);
                }
            };
        }
    }
}
