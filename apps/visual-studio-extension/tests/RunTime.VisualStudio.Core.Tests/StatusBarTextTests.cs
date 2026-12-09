using RunTime.VisualStudio.Core;
using Xunit;

namespace RunTime.VisualStudio.Core.Tests
{
    public class StatusBarTextTests
    {
        [Theory]
        [InlineData(0, "0 mins")]
        [InlineData(60, "1 min")]
        [InlineData(3600, "1 hr")]
        [InlineData(3600 * 3 + 8 * 60, "3 hrs 8 mins")]
        [InlineData(-5, "0 mins")]
        public void FormatDurationMatchesVsCodeWording(int seconds, string expected)
        {
            Assert.Equal(expected, StatusBarText.FormatDuration(seconds));
        }

        [Fact]
        public void BuildShowsCurrentProjectFirstWithAllProjectsTotal()
        {
            var text = StatusBarText.Build(true, "Tamimah.Gtcc", 40 * 60, 2 * 3600 + 50 * 60, 0);

            Assert.Equal("Tamimah.Gtcc: 40 mins today (all 2 hrs 50 mins) | Synced", text);
        }

        [Fact]
        public void BuildUsesUnassignedWhenNoProjectMatched()
        {
            var text = StatusBarText.Build(true, "Unassigned", 0, 600, 3);

            Assert.Equal("Unassigned: 0 mins today (all 10 mins) | Pending 3", text);
        }

        [Fact]
        public void BuildSignedOutPromptsSignIn()
        {
            Assert.Equal(
                "RunTime: not signed in (Tools > RunTime > Sign In...)",
                StatusBarText.Build(false, "Tamimah.Gtcc", 0, 0, 0));
        }
    }
}
